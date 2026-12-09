// TEST-83 (hallazgo 7, tanda 2): ParseWhatsAppModal — el modal de "Pegar
// pedido" (texto / captura / dictado). Es 100 % controlado por props (no usa
// contexto), asi que se prueba solo: lo que el usuario ve en cada fase y que
// cada boton llama al handler correcto con el argumento correcto. La logica
// del parseo en si (handleParseOrder, aplicarParseo) vive en TabNuevo y se
// prueba en tab-nuevo.test.jsx.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import ParseWhatsAppModal from "../src/components/ParseWhatsAppModal.jsx";

afterEach(cleanup);

function montar(overrides = {}) {
  const props = {
    parseText: "", setParseText: vi.fn(),
    parseImage: null, setParseImage: vi.fn(),
    parseResult: null, setParseResult: vi.fn(),
    parseError: null, setParseError: vi.fn(),
    parseLoading: false,
    parseFileRef: { current: null },
    onClose: vi.fn(), onAnalyze: vi.fn(), onApply: vi.fn(), onToggleListening: vi.fn(),
    handleParsePaste: vi.fn(), handleParseDrop: vi.fn(), handleParseImageFile: vi.fn(),
    ...overrides,
  };
  const utils = render(<ParseWhatsAppModal {...props} />);
  return { ...utils, props };
}
const analizar = () => screen.getByRole("button", { name: /Analizar|Analizando/ });

const RESULTADO = {
  ok: true, confidence: "high",
  cliente: "Ana Ruiz", clienteId: "c1", clienteExiste: true, telefono: "612345678",
  fecha: "2026-09-12", hora: "10:30", notas: "Sin nueces",
  lineas: [{ nombre: "Brownie", cantidad: 3, matched: true }, { nombre: "Mollete", cantidad: 1, matched: false }],
  warnings: ["Producto no reconocido: Mollete"],
};

describe("ParseWhatsAppModal · fase de entrada", () => {
  it("sin texto ni imagen no se puede analizar; con texto si; con imagen tambien aunque no haya texto", () => {
    const { rerender, props } = montar();
    expect(screen.getByText("Pegar pedido")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("O pega aqui el texto del mensaje...")).toBeInTheDocument();
    expect(analizar()).toBeDisabled();
    rerender(<ParseWhatsAppModal {...props} parseText="   " />);
    expect(analizar()).toBeDisabled();
    rerender(<ParseWhatsAppModal {...props} parseText="2 brownies para Ana" />);
    expect(analizar()).toBeEnabled();
    fireEvent.click(analizar());
    expect(props.onAnalyze).toHaveBeenCalledTimes(1);
    rerender(<ParseWhatsAppModal {...props} parseText="" parseImage={{ dataUrl: "data:image/png;base64,AAA", fileName: "captura.png" }} />);
    expect(analizar()).toBeEnabled();
    expect(screen.getByAltText("Captura").getAttribute("src")).toBe("data:image/png;base64,AAA");
    expect(screen.getByText("captura.png")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Contexto adicional (opcional)...")).toBeInTheDocument();
    expect(screen.queryByText("Arrastra una captura o pulsa para seleccionar")).toBeNull();
  });

  it("escribir en el textarea llama a setParseText; quitar la imagen llama a setParseImage(null)", () => {
    const { props } = montar({ parseImage: { dataUrl: "data:image/png;base64,AAA" } });
    fireEvent.change(screen.getByPlaceholderText("Contexto adicional (opcional)..."), { target: { value: "hola" } });
    expect(props.setParseText).toHaveBeenCalledWith("hola");
    expect(screen.getByText("Imagen pegada")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "×" }));
    expect(props.setParseImage).toHaveBeenCalledWith(null);
  });

  it("elegir un fichero de imagen llama a handleParseImageFile con el File; soltar una imagen llama a handleParseDrop", () => {
    const { props, container } = montar();
    const file = new File(["x"], "foto.png", { type: "image/png" });
    const input = container.querySelector('input[type="file"]');
    expect(input.getAttribute("accept")).toBe("image/*");
    fireEvent.change(input, { target: { files: [file] } });
    expect(props.handleParseImageFile).toHaveBeenCalledWith(file);
    fireEvent.drop(screen.getByText("Arrastra una captura o pulsa para seleccionar"), { dataTransfer: { files: [file] } });
    expect(props.handleParseDrop).toHaveBeenCalledTimes(1);
  });

  it("Dictar → onToggleListening; Cancelar → onClose; el fondo cierra salvo mientras analiza", () => {
    const { props, container, rerender } = montar({ parseText: "2 brownies" });
    fireEvent.click(screen.getByTitle("Dictar con microfono"));
    expect(props.onToggleListening).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.firstChild);
    expect(props.onClose).toHaveBeenCalledTimes(2);
    rerender(<ParseWhatsAppModal {...props} parseLoading={true} />);
    fireEvent.click(container.firstChild);
    expect(props.onClose).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Analizando..." })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
  });

  it("el error del analisis se muestra en un banner", () => {
    montar({ parseError: "El servicio de IA está saturado" });
    expect(screen.getByText("El servicio de IA está saturado")).toBeInTheDocument();
  });
});

describe("ParseWhatsAppModal · fase de preview", () => {
  it("muestra confianza, cliente (EN BD), telefono, fecha con hora, notas, productos con OK/? y warnings", () => {
    montar({ parseResult: RESULTADO });
    expect(screen.getByText("Alta confianza")).toBeInTheDocument();
    expect(screen.getByText("Ana Ruiz")).toBeInTheDocument();
    expect(screen.getByText("EN BD")).toBeInTheDocument();
    expect(screen.getByText("612345678")).toBeInTheDocument();
    expect(screen.getByText(/a las 10:30/)).toBeInTheDocument();
    expect(screen.getByText("Sin nueces")).toBeInTheDocument();
    expect(screen.getByText("Brownie")).toBeInTheDocument();
    expect(screen.getByText("x3")).toBeInTheDocument();
    expect(screen.getByText("OK")).toBeInTheDocument();
    expect(screen.getByText("Mollete")).toBeInTheDocument();
    expect(screen.getByText("?")).toBeInTheDocument();
    expect(screen.getByText("Producto no reconocido: Mollete")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/pega aqui/)).toBeNull(); // la fase de entrada desaparece
  });

  it("cliente nuevo → NUEVO; confianza media/baja; sin datos ni productos → mensajes de vacio", () => {
    const { rerender, props } = montar({ parseResult: { ...RESULTADO, clienteExiste: false, clienteId: null, confidence: "medium" } });
    expect(screen.getByText("NUEVO")).toBeInTheDocument();
    expect(screen.getByText("Confianza media")).toBeInTheDocument();
    rerender(<ParseWhatsAppModal {...props} parseResult={{ ok: true, confidence: "low", lineas: [], warnings: [] }} />);
    expect(screen.getByText("Baja confianza")).toBeInTheDocument();
    expect(screen.getByText("No se detectaron datos del cliente")).toBeInTheDocument();
    expect(screen.getByText("No se detectaron productos")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aplicar" })).toBeDisabled();
  });

  it("Aplicar entrega al padre EL MISMO objeto del resultado; deshabilitado si ninguna linea casa con el catalogo", () => {
    const { props, rerender } = montar({ parseResult: RESULTADO });
    fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    expect(props.onApply).toHaveBeenCalledTimes(1);
    expect(props.onApply.mock.calls[0][0]).toBe(RESULTADO);
    rerender(<ParseWhatsAppModal {...props} parseResult={{ ...RESULTADO, lineas: RESULTADO.lineas.map(l => ({ ...l, matched: false })) }} />);
    expect(screen.getByRole("button", { name: "Aplicar" })).toBeDisabled();
  });

  it("Volver limpia el resultado y el error (vuelve a la fase de entrada sin perder el texto)", () => {
    const { props } = montar({ parseResult: RESULTADO, parseText: "texto original" });
    fireEvent.click(screen.getByRole("button", { name: "Volver" }));
    expect(props.setParseResult).toHaveBeenCalledWith(null);
    expect(props.setParseError).toHaveBeenCalledWith(null);
    expect(props.setParseText).not.toHaveBeenCalled();
  });
});
