import { describe, it, expect } from "vitest";
import { CATALOGO_FALLBACK } from "../src/constants/catalogo.js";
import {
  candidatosCatalogo, opcionesFecha, siguientePaso, cantidadValida, esFechaISO,
  combinarLineas, limpiarRef, parcial, textoPregunta,
  tecladoPregunta, tecladoEdicion, tecladoCambiarProducto, tecladoFechas, tecladoDimelo,
  aplicarBoton, aplicarTextoBorrador, RX_BOTON_BORRADOR,
} from "../api/_bot-borrador.js";
import { matchCatalogo } from "../api/telegram-webhook.js";

// ─── FEAT-98 (lógica pura): botones en vez de preguntas ───
// Encargo de Javi (24-sep-2026): que Elena deje de TECLEAR cuando el bot le
// pregunta por un pedido de captura. Los /fallo de ago-sep son casi todos de
// reconocimiento de producto (-B, -C, -F, -J, -M). Aquí se prueba el
// comportamiento de cada botón sobre el borrador, sin Telegram ni Notion.

const CAT = CATALOGO_FALLBACK;
const codigos = (kb) => kb.flat().map((b) => b.callback_data);

describe("candidatosCatalogo — los 3 más parecidos del catálogo real", () => {
  it("«hogaza de trigo sarraceno» (el caso -J) → las hogazas, nunca la de 1 kg", () => {
    const c = candidatosCatalogo("hogaza de trigo sarraceno", CAT);
    expect(c).toContain("Hogaza rústica");
    expect(c).toContain("Hogaza Pan de miel y semillas");
    expect(c.some((n) => /1 kg/.test(n))).toBe(false);
  });
  it("con kilo explícito sí se ofrecen las de 1 kg", () => {
    expect(candidatosCatalogo("hogaza grande", CAT, { permitirKilo: true }).some((n) => /1 kg/.test(n))).toBe(true);
  });
  it("«bollo» → Bollo Adolescente primero y Bollitos después (los dos, que decida Elena)", () => {
    expect(candidatosCatalogo("bollo", CAT).slice(0, 2)).toEqual(["Bollo Adolescente", "Bollitos"]);
  });
  it("«miel y semillas» (ambiguo, -M) → ofrece la hogaza entre las opciones", () => {
    expect(candidatosCatalogo("miel y semillas", CAT)).toContain("Hogaza Pan de miel y semillas");
  });
  it("una errata sin palabras en común también encuentra el producto («brauni» → Brownie)", () => {
    expect(candidatosCatalogo("brauni", CAT)).toContain("Brownie");
  });
  it("como máximo 3, sin repetidos, y lo que no se parece a nada → ninguno", () => {
    expect(candidatosCatalogo("pan", CAT).length).toBeLessThanOrEqual(3);
    expect(candidatosCatalogo("cruasan de mantequilla", CAT)).toEqual([]);
    expect(candidatosCatalogo("", CAT)).toEqual([]);
  });
  it("determinista: misma entrada, misma salida y mismo orden", () => {
    expect(candidatosCatalogo("tarta de queso con arandanos", CAT)).toEqual(candidatosCatalogo("tarta de queso con arandanos", CAT));
  });
  it("`excluir` quita el producto que ya está (para «cambiar producto»)", () => {
    expect(candidatosCatalogo("Bollitos", CAT, { excluir: ["Bollitos"] })).not.toContain("Bollitos");
  });
});

describe("opcionesFecha — Hoy · Mañana · próximos días de apertura según Horario", () => {
  // 2026-09-25 es viernes. Horario: lunes a viernes abierto, sábado y domingo cerrado.
  const LV = Array.from({ length: 7 }, (_, i) => ({ abierto: i < 5 }));
  it("Hoy y Mañana siempre (con «cerrado» si lo está); después solo días abiertos", () => {
    const o = opcionesFecha("2026-09-25", LV);
    expect(o.map((x) => x.fecha)).toEqual(["2026-09-25", "2026-09-26", "2026-09-28", "2026-09-29", "2026-09-30"]);
    expect(o[0].etiqueta).toBe("Hoy · vie 25");
    expect(o[1].etiqueta).toBe("Mañana · sáb 26 (cerrado)");
    expect(o.map((x) => x.fecha)).not.toContain("2026-09-27"); // domingo cerrado, ni aparece
  });
  it("sin horario (Notion falló) → los 5 días seguidos, sin esconder ninguno", () => {
    expect(opcionesFecha("2026-09-24", null).map((x) => x.fecha))
      .toEqual(["2026-09-24", "2026-09-25", "2026-09-26", "2026-09-27", "2026-09-28"]);
  });
  it("la fecha la calcula el código (cambio de mes y de año sin tropiezos)", () => {
    expect(opcionesFecha("2026-12-31", null).map((x) => x.fecha).slice(0, 2)).toEqual(["2026-12-31", "2027-01-01"]);
  });
});

describe("siguientePaso — una pregunta cada vez, en orden", () => {
  const base = { cliente: "Ana", fecha: "2026-09-26", lineas: [{ nombre: "Chapata", cantidad: 2 }] };
  it("producto no reconocido → antes que cliente y fecha", () => {
    expect(siguientePaso({ ...base, cliente: null, fecha: null, _u: [{ t: "x", c: 1, k: [] }] })).toBe("producto");
  });
  it("producto resuelto pero sin cantidad → cantidad", () => {
    expect(siguientePaso({ ...base, _u: [{ t: "hogaza", c: null, m: "Hogaza rústica" }] })).toBe("cantidad");
  });
  it("después cliente, productos, fecha y por fin la tarjeta", () => {
    expect(siguientePaso({ ...base, cliente: null })).toBe("cliente");
    expect(siguientePaso({ ...base, lineas: [] })).toBe("productos");
    expect(siguientePaso({ ...base, fecha: null })).toBe("fecha");
    expect(siguientePaso(base)).toBe("tarjeta");
  });
});

describe("utilidades", () => {
  it("cantidadValida: enteros y cifras en texto, nada de palabras ni absurdos", () => {
    expect(cantidadValida(3)).toBe(3);
    expect(cantidadValida("12")).toBe(12);
    expect(cantidadValida("una")).toBeNull();
    expect(cantidadValida(0)).toBeNull();
    expect(cantidadValida(5000)).toBeNull();
  });
  it("esFechaISO rechaza fechas que no existen", () => {
    expect(esFechaISO("2026-09-30")).toBe(true);
    expect(esFechaISO("2026-02-30")).toBe(false);
    expect(esFechaISO("30-09-2026")).toBe(false);
  });
  it("combinarLineas: la nueva sustituye a la del mismo producto y el resto se conserva", () => {
    const prev = [{ nombre: "Bollitos", cantidad: 7 }, { nombre: "Chapata", cantidad: 2 }];
    expect(combinarLineas(prev, [{ nombre: "Chapata", cantidad: 5 }, { nombre: "Hogaza rústica", cantidad: 1 }]))
      .toEqual([{ nombre: "Bollitos", cantidad: 7 }, { nombre: "Chapata", cantidad: 5 }, { nombre: "Hogaza rústica", cantidad: 1 }]);
  });
  it("limpiarRef: el pedido sin restos de la interfaz (lo que llega a Notion)", () => {
    const r = limpiarRef({ _p: 1, _q: "fecha", _u: [], _ck: [{ n: "X" }], _k: ["a"], _ki: 0, _d: "abcdef0123", _o: "captura", cliente: "Ana", fecha: "2026-09-26", lineas: [{ nombre: "Chapata", cantidad: 2, extra: 1 }] });
    expect(r).toEqual({ cliente: "Ana", telefono: null, fecha: "2026-09-26", hora: null, pagado: false, notas: null, lineas: [{ nombre: "Chapata", cantidad: 2 }], _d: "abcdef0123", _o: "captura" });
  });
});

describe("teclados — callback_data de Telegram ≤ 64 bytes, siempre", () => {
  const largo = "Tarta de queso con frutos rojos San Valentín ".repeat(3).trim();
  const d = {
    _p: 1, cliente: null, telefono: "600111222", fecha: null,
    lineas: Array.from({ length: 12 }, (_, i) => ({ nombre: `${largo} ${i}`, cantidad: 999 })),
    _u: [{ t: largo, c: null, k: [largo, largo, largo] }],
    _ck: [{ n: largo, nuevo: 1 }, { n: largo }],
  };
  it("ningún botón de ninguna vista pasa de 64 bytes, aunque los nombres sean enormes", () => {
    const completo = { ...d, _p: undefined, _u: undefined, fecha: "2026-09-26", cliente: "Ana", _k: [largo, largo], _ki: 11 };
    const teclados = [
      tecladoPregunta(d, "producto"), tecladoPregunta({ ...d, _u: [{ t: "x", m: largo }] }, "cantidad"),
      tecladoPregunta(d, "cliente"), tecladoPregunta(d, "fecha", { fechas: opcionesFecha("2026-09-24", null) }),
      tecladoEdicion(completo), tecladoCambiarProducto(completo), tecladoFechas(opcionesFecha("2026-09-24", null), { volver: true }),
      tecladoDimelo(d), tecladoDimelo(completo),
    ];
    for (const kb of teclados) {
      for (const b of kb.flat()) {
        expect(Buffer.byteLength(b.callback_data, "utf8")).toBeLessThanOrEqual(64);
        // y cada código que no es de otro flujo lo reconoce el enrutador del borrador
        if (b.callback_data !== "no") expect(RX_BOTON_BORRADOR.test(b.callback_data)).toBe(true);
      }
    }
  });
  it("recortar una etiqueta nunca parte un emoji (un sustituto suelto hace que Telegram rechace el mensaje)", () => {
    const nombre = `${"x".repeat(27)}🥐🥐🥐🥐🥐🥐`; // «1x » + 27 = 30 unidades: el corte a 31 cae DENTRO del primer 🥐 si se cuenta en UTF-16
    const kb = tecladoEdicion({ cliente: "Ana", fecha: "2026-09-26", lineas: [{ nombre, cantidad: 1 }] });
    for (const b of kb.flat()) expect(b.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
  it("toda pregunta ofrece «❌ Descartar pedido» (desenlace explícito, medible)", () => {
    for (const paso of ["producto", "cantidad", "cliente", "productos", "fecha"]) {
      expect(codigos(tecladoPregunta({ ...d, _u: [{ t: "x", c: 1, m: "Chapata", k: [] }] }, paso))).toContain("no");
    }
  });
});

describe("aplicarBoton — preguntas", () => {
  const J = {
    _p: 1, _d: "abcdef0123", cliente: "Marta Conde", fecha: "2026-09-26",
    lineas: [{ nombre: "Bollitos", cantidad: 7 }],
    _u: [{ t: "hogaza de trigo sarraceno", c: 1, k: ["Hogaza rústica", "Hogaza Pan de miel y semillas"] }],
  };
  it("bp|i elige el candidato: la línea entra con SU cantidad y la de antes se conserva (-J)", () => {
    const r = aplicarBoton(J, "bp|0");
    expect(r.vista).toBe("avanzar");
    expect(r.draft.lineas).toEqual([{ nombre: "Bollitos", cantidad: 7 }, { nombre: "Hogaza rústica", cantidad: 1 }]);
    expect(r.draft._u).toEqual([]);
    expect(r.efecto).toEqual({ tipo: "respuesta", motivo: "producto", via: "boton" });
  });
  it("bp|i sin cantidad válida → pasa a preguntar la cantidad (botones 1-6)", () => {
    const r = aplicarBoton({ ...J, _u: [{ ...J._u[0], c: null, cr: "unas cuantas" }] }, "bp|1");
    expect(siguientePaso(r.draft)).toBe("cantidad");
    expect(r.draft._u[0].m).toBe("Hogaza Pan de miel y semillas");
    const r2 = aplicarBoton(r.draft, "bq|3");
    expect(r2.draft.lineas.at(-1)).toEqual({ nombre: "Hogaza Pan de miel y semillas", cantidad: 3 });
  });
  it("bpx: «No lo añadas» quita solo esa línea pendiente", () => {
    const r = aplicarBoton(J, "bpx");
    expect(r.draft._u).toEqual([]);
    expect(r.draft.lineas).toEqual(J.lineas);
    expect(r.efecto.cambio).toBe("quitar");
  });
  it("un índice que no existe o un botón de otra fase → aviso y nada cambia", () => {
    expect(aplicarBoton(J, "bp|7").error).toBeTruthy();
    expect(aplicarBoton(J, "e+|0").error).toBeTruthy();                // botón de corregir sobre un parcial
    expect(aplicarBoton({ ...J, _p: undefined }, "bp|0").error).toBeTruthy(); // botón de pregunta sobre un pedido completo
    expect(aplicarBoton(J, "loquesea").error).toBeTruthy();
  });
  it("«Hoy» pulsado al día siguiente (botón viejo) no crea un pedido en el pasado", () => {
    expect(aplicarBoton({ ...J, fecha: null }, "bf|2026-09-23", { hoy: "2026-09-24" }).error).toMatch(/ya pasó/);
    expect(aplicarBoton({ ...J, fecha: null }, "bf|2026-09-24", { hoy: "2026-09-24" }).draft.fecha).toBe("2026-09-24");
  });
  it("bf|fecha pone la fecha; una fecha imposible no pasa", () => {
    expect(aplicarBoton({ ...J, fecha: null }, "bf|2026-09-30").draft.fecha).toBe("2026-09-30");
    expect(aplicarBoton({ ...J, fecha: null }, "bf|2026-02-30").error).toBeTruthy();
  });
  it("bc|i pone el cliente elegido (crear nuevo o ficha parecida)", () => {
    const d = { ...J, cliente: null, telefono: "600111222", _ck: [{ n: "Mari", nuevo: 1 }, { n: "Mari Carmen López" }] };
    expect(aplicarBoton(d, "bc|0").draft.cliente).toBe("Mari");
    expect(aplicarBoton(d, "bc|0").efecto.cambio).toBe("cliente_nuevo");
    expect(aplicarBoton(d, "bc|1").draft.cliente).toBe("Mari Carmen López");
    expect(aplicarBoton(d, "bc|1").draft._ck).toBeUndefined();
  });
  it("✍️ Otro → vista para pedirlo por escrito (producto, cantidad, cliente, fecha)", () => {
    expect(aplicarBoton(J, "bpo")).toMatchObject({ vista: "pedir_texto", motivo: "producto" });
    expect(aplicarBoton({ ...J, _u: [{ t: "x", c: null, m: "Chapata" }] }, "bqo")).toMatchObject({ motivo: "cantidad" });
    expect(aplicarBoton(J, "bco")).toMatchObject({ motivo: "cliente" });
    expect(aplicarBoton(J, "bfo")).toMatchObject({ motivo: "fecha" });
  });
});

describe("aplicarBoton — ✏️ Corregir en la tarjeta", () => {
  const T = { _d: "abcdef0123", cliente: "Ana", fecha: "2026-09-26", lineas: [{ nombre: "Bollitos", cantidad: 7 }, { nombre: "Chapata", cantidad: 1 }] };
  it("➕/➖ cambian la cantidad de ESA línea y siguen en modo corregir", () => {
    const mas = aplicarBoton(T, "e+|0");
    expect(mas.vista).toBe("edicion");
    expect(mas.draft.lineas[0].cantidad).toBe(8);
    expect(mas.efecto).toEqual({ tipo: "correccion", cambio: "mas", via: "boton" });
    expect(aplicarBoton(T, "e-|0").draft.lineas[0].cantidad).toBe(6);
  });
  it("➖ en 1 no deja la línea a 0: avisa de que se quita con 🗑", () => {
    expect(aplicarBoton(T, "e-|1").error).toMatch(/Mínimo 1/);
  });
  it("🗑 quita la línea; la última no se puede quitar (para eso está Descartar)", () => {
    const r = aplicarBoton(T, "ex|1");
    expect(r.draft.lineas).toEqual([{ nombre: "Bollitos", cantidad: 7 }]);
    expect(aplicarBoton(r.draft, "ex|0").error).toMatch(/única línea/);
  });
  it("cambiar producto: ep|i guarda los candidatos en el borrador y epc|j los aplica", () => {
    const r = aplicarBoton(T, "ep|0", { catalog: CAT });
    expect(r.vista).toBe("cambiar_producto");
    expect(r.draft._ki).toBe(0);
    expect(r.draft._k).not.toContain("Bollitos");
    const j = r.draft._k.indexOf("Bollo Adolescente");
    expect(j).toBeGreaterThanOrEqual(0);
    const r2 = aplicarBoton(r.draft, `epc|${j}`);
    expect(r2.draft.lineas[0]).toEqual({ nombre: "Bollo Adolescente", cantidad: 7 }); // la cantidad se conserva
    expect(r2.draft._k).toBeUndefined();
    expect(r2.efecto.cambio).toBe("producto");
  });
  it("📅 cambiar fecha desde corregir: ef → fechas, bf → vuelve a la tarjeta (corrección medida)", () => {
    expect(aplicarBoton(T, "ef").vista).toBe("fechas");
    const r = aplicarBoton(T, "bf|2026-09-29");
    expect(r.draft.fecha).toBe("2026-09-29");
    expect(r.vista).toBe("avanzar");
    expect(siguientePaso(r.draft)).toBe("tarjeta");
    expect(r.efecto).toEqual({ tipo: "correccion", cambio: "fecha", via: "boton" });
  });
  it("✅ Listo (eok) vuelve a la tarjeta sin restos de la vista", () => {
    const r = aplicarBoton({ ...T, _k: ["x"], _ki: 0 }, "eok");
    expect(r.vista).toBe("avanzar");
    expect(r.draft._k).toBeUndefined();
  });
});

describe("aplicarTextoBorrador — la respuesta escrita tras «✍️ Otro», sin IA", () => {
  const P = { _p: 1, _d: "abcdef0123", cliente: "Ana", fecha: "2026-09-26", lineas: [{ nombre: "Bollitos", cantidad: 7 }], _u: [{ t: "hogaza de trigo sarraceno", c: 1, k: [] }] };
  it("«es la hogaza rústica» → casa con el catálogo y conserva la cantidad que se leyó", () => {
    const r = aplicarTextoBorrador(P, "producto", "es la hogaza rústica", CAT, matchCatalogo);
    expect(r.draft.lineas).toEqual([{ nombre: "Bollitos", cantidad: 7 }, { nombre: "Hogaza rústica", cantidad: 1 }]);
    expect(r.draft._u).toEqual([]);
  });
  it("«2 chapatas» → el número de delante es la cantidad", () => {
    const r = aplicarTextoBorrador(P, "producto", "2 chapatas", CAT, matchCatalogo);
    expect(r.draft.lineas.at(-1)).toEqual({ nombre: "Chapata", cantidad: 2 });
  });
  it("si sigue sin casar, vuelve a preguntar con candidatos de lo que ha escrito AHORA", () => {
    const r = aplicarTextoBorrador(P, "producto", "brauni", CAT, matchCatalogo);
    expect(r.draft._u[0].t).toBe("brauni");
    expect(r.draft._u[0].k).toContain("Brownie");
    expect(siguientePaso(r.draft)).toBe("producto");
  });
  it("sin kilo explícito, una respuesta que casa con la de 1 kg se degrada a la normal (FIX-67)", () => {
    const r = aplicarTextoBorrador(P, "producto", "1 kg hogaza rústica", CAT, matchCatalogo);
    expect(r.draft.lineas.at(-1).nombre).toBe("1 kg Hogaza rústica"); // aquí SÍ dijo kilo
    const r2 = aplicarTextoBorrador(P, "producto", "hogaza rustica", CAT, matchCatalogo);
    expect(r2.draft.lineas.at(-1).nombre).toBe("Hogaza rústica");
  });
  it("cantidad: «12» (o «son 12») → la pone; texto sin cifra → vuelve a preguntar con aviso", () => {
    const C = { ...P, _u: [{ t: "hogaza", c: null, m: "Hogaza rústica" }] };
    expect(aplicarTextoBorrador(C, "cantidad", "son 12", CAT, matchCatalogo).draft.lineas.at(-1)).toEqual({ nombre: "Hogaza rústica", cantidad: 12 });
    const r = aplicarTextoBorrador(C, "cantidad", "unas cuantas", CAT, matchCatalogo);
    expect(r.aviso).toBeTruthy();
    expect(siguientePaso(r.draft)).toBe("cantidad");
  });
  it("modo linea (corregir): cambia el producto de esa línea y conserva su cantidad", () => {
    const T = { _d: "abcdef0123", cliente: "Ana", fecha: "2026-09-26", lineas: [{ nombre: "Bollitos", cantidad: 7 }], _ki: 0, _k: [] };
    const r = aplicarTextoBorrador(T, "linea", "bollo adolescente", CAT, matchCatalogo);
    expect(r.vista).toBe("edicion");
    expect(r.draft.lineas).toEqual([{ nombre: "Bollo Adolescente", cantidad: 7 }]);
  });
});

describe("textoPregunta — dice todo lo que falta, pregunta una cosa", () => {
  it("producto + cliente a la vez: el texto nombra los dos; los botones son del producto", () => {
    const d = parcial({ _d: "abcdef0123", cliente: null, telefono: null, lineas: [], _u: [{ t: "tarta unicornio", c: 2, k: ["Tarta de queso"] }] }, "producto");
    const t = textoPregunta(d, "producto");
    expect(t).toContain("no reconozco en el catálogo: <i>tarta unicornio</i>");
    expect(t).toContain("el <b>cliente</b>");
    expect(codigos(tecladoPregunta(d, "producto"))).toEqual(["bp|0", "bpo", "bpx", "no"]);
  });
});
