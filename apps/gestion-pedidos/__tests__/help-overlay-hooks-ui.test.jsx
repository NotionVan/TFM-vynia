// TEST-83 (hallazgo 7, tanda 2): HelpOverlay, useGlassCalendar, useTooltip,
// PhoneMenuPopover y ListeningPopup — piezas de UI sin ningun test. Los dos
// hooks se prueban con un componente host minimo (el mismo cableado que hace
// App.jsx), no con renderHook: uno devuelve JSX y el otro escucha en document.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";
import HelpOverlay from "../src/components/HelpOverlay.jsx";
import HELP_CONTENT from "../src/constants/helpContent.jsx";
import useGlassCalendar from "../src/hooks/useGlassCalendar.jsx";
import useTooltip from "../src/hooks/useTooltip.js";
import PhoneMenuPopover from "../src/components/PhoneMenuPopover.jsx";
import ListeningPopup from "../src/components/ListeningPopup.jsx";

afterEach(cleanup);

describe("HelpOverlay", () => {
  const cards = (c) => c.querySelectorAll(".help-bento-card");
  const items = (c) => c.querySelectorAll(".help-list-item");

  it("sin categoria inicial pinta el bento con las 6 categorias y el titulo 'Manual de uso'", () => {
    const { container } = render(<HelpOverlay onClose={vi.fn()} />);
    expect(HELP_CONTENT).toHaveLength(6);
    expect(cards(container)).toHaveLength(6);
    expect(screen.getByRole("heading", { name: "Manual de uso" })).toBeInTheDocument();
    for (const cat of HELP_CONTENT) expect(screen.getByText(cat.title)).toBeInTheDocument();
    expect(screen.getByText("12 temas")).toBeInTheDocument(); // Pedidos
  });

  it("con initialCategory entra directo en la lista de esa categoria, con todas sus secciones", () => {
    const { container } = render(<HelpOverlay initialCategory="produccion" onClose={vi.fn()} />);
    const cat = HELP_CONTENT.find(c => c.id === "produccion");
    expect(screen.getByRole("heading", { name: cat.title })).toBeInTheDocument();
    expect(items(container)).toHaveLength(cat.sections.length);
    expect(screen.getByText(cat.sections[0].title)).toBeInTheDocument();
  });

  it("click en una tarjeta abre su lista; expandir muestra pasos/tip, segundo click colapsa, varias abiertas a la vez", () => {
    const { container } = render(<HelpOverlay onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("Seguimiento"));
    const cat = HELP_CONTENT.find(c => c.id === "seguimiento");
    expect(items(container)).toHaveLength(cat.sections.length);
    const conPasos = cat.sections.findIndex(s => s.steps?.length);
    expect(conPasos).toBeGreaterThanOrEqual(0);
    const sec = cat.sections[conPasos];
    expect(screen.queryByText(sec.steps[0])).toBeNull();
    fireEvent.click(screen.getByText(sec.title));
    expect(screen.getByText(sec.steps[0])).toBeInTheDocument();
    if (sec.tip) expect(screen.getByText(sec.tip)).toBeInTheDocument();
    // otra seccion abierta a la vez
    const otra = cat.sections.find((s, i) => i !== conPasos);
    fireEvent.click(screen.getByText(otra.title));
    expect(screen.getByText(sec.steps[0])).toBeInTheDocument();
    // colapsa la primera
    fireEvent.click(screen.getByText(sec.title));
    expect(screen.queryByText(sec.steps[0])).toBeNull();
  });

  it("volver al bento colapsa todo: al reentrar, ninguna seccion queda abierta", () => {
    const { container } = render(<HelpOverlay initialCategory="seguimiento" onClose={vi.fn()} />);
    const cat = HELP_CONTENT.find(c => c.id === "seguimiento");
    const sec = cat.sections.find(s => s.steps?.length);
    fireEvent.click(screen.getByText(sec.title));
    expect(screen.getByText(sec.steps[0])).toBeInTheDocument();
    // el boton "volver" es el primero de la cabecera (solo icono)
    fireEvent.click(container.querySelectorAll("button")[0]);
    expect(cards(container)).toHaveLength(6);
    fireEvent.click(screen.getByText("Seguimiento"));
    expect(screen.queryByText(sec.steps[0])).toBeNull();
  });

  it("la ✕ y el fondo cierran; el click dentro de la tarjeta no", () => {
    const onClose = vi.fn();
    const { container } = render(<HelpOverlay onClose={onClose} />);
    fireEvent.click(screen.getByRole("heading", { name: "Manual de uso" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "✕" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.querySelector("[data-help-overlay]"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("useGlassCalendar (con un host como el de TabPedidos)", () => {
  beforeAll(() => { Element.prototype.scrollIntoView = vi.fn(); });
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 8, 15, 12)); });
  afterEach(() => { vi.useRealTimers(); });

  function Host({ onChange, sel = "2026-09-10" }) {
    const { openGlassCal, renderGlassCal, glassCalTarget } = useGlassCalendar();
    return (
      <div>
        <button onClick={() => openGlassCal("pedidos", sel)}>abrir</button>
        <span data-testid="target">{glassCalTarget || "cerrado"}</span>
        {renderGlassCal("pedidos", sel, onChange)}
      </div>
    );
  }
  const abrir = () => fireEvent.click(screen.getByRole("button", { name: "abrir" }));

  it("abre en el mes de la fecha seleccionada con sus 30 dias; elegir un dia llama a onChange con el ISO y cierra", () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    expect(screen.getByTestId("target")).toHaveTextContent("cerrado");
    abrir();
    expect(screen.getByText(/septiembre/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "30" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "31" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "22" }));
    expect(onChange).toHaveBeenCalledWith("2026-09-22");
    expect(screen.getByTestId("target")).toHaveTextContent("cerrado");
    expect(screen.queryByText(/septiembre/i)).toBeNull();
  });

  it("volver a pulsar el mismo target lo cierra (toggle); navegar cambia de mes y cruza el año", () => {
    render(<Host onChange={vi.fn()} sel="2026-12-10" />);
    abrir();
    expect(screen.getByText(/diciembre/i)).toBeInTheDocument();
    const nav = screen.getByText(/diciembre/i).parentElement.querySelectorAll("button");
    fireEvent.click(nav[1]); // siguiente
    expect(screen.getByText(/enero/i)).toBeInTheDocument();
    fireEvent.click(nav[0]); fireEvent.click(nav[0]); // dos atras
    expect(screen.getByText(/noviembre/i)).toBeInTheDocument();
    abrir();
    expect(screen.getByTestId("target")).toHaveTextContent("cerrado");
  });

  it("un mousedown fuera del calendario lo cierra; dentro, no", () => {
    render(<Host onChange={vi.fn()} />);
    abrir();
    fireEvent.mouseDown(screen.getByRole("button", { name: "15" }));
    expect(screen.getByTestId("target")).toHaveTextContent("pedidos");
    fireEvent.mouseDown(document.body);
    expect(screen.getByTestId("target")).toHaveTextContent("cerrado");
  });
});

describe("useTooltip (con un host)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  function Host() {
    const tip = useTooltip();
    return (
      <div>
        <button title="Imprimir listado">imp</button>
        <span data-testid="tip">{tip ? JSON.stringify(tip) : "nada"}</span>
      </div>
    );
  }

  it("en desktop, pasar el raton muestra el texto del title (y lo aparca en data-tip para que el navegador no pinte el suyo); salir lo restaura", () => {
    render(<Host />);
    const btn = screen.getByRole("button", { name: "imp" });
    fireEvent.mouseOver(btn);
    expect(JSON.parse(screen.getByTestId("tip").textContent)).toEqual({ text: "Imprimir listado", x: 70, y: 6, flip: true });
    expect(btn.getAttribute("title")).toBeNull();
    expect(btn.getAttribute("data-tip")).toBe("Imprimir listado");
    fireEvent.mouseOut(btn, { relatedTarget: document.body });
    expect(screen.getByTestId("tip")).toHaveTextContent("nada");
    expect(btn.getAttribute("title")).toBe("Imprimir listado");
    expect(btn.getAttribute("data-tip")).toBeNull();
  });

  it("en movil, una pulsacion larga (400 ms) lo muestra y al soltar se oculta a los 1,5 s; el scroll lo oculta al instante", () => {
    render(<Host />);
    const btn = screen.getByRole("button", { name: "imp" });
    fireEvent.touchStart(btn);
    act(() => { vi.advanceTimersByTime(399); });
    expect(screen.getByTestId("tip")).toHaveTextContent("nada");
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByTestId("tip")).toHaveTextContent("Imprimir listado");
    fireEvent.touchEnd(btn);
    act(() => { vi.advanceTimersByTime(1499); });
    expect(screen.getByTestId("tip")).toHaveTextContent("Imprimir listado");
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByTestId("tip")).toHaveTextContent("nada");
    // un toque corto no llega a mostrarlo
    fireEvent.touchStart(btn);
    act(() => { vi.advanceTimersByTime(100); });
    fireEvent.touchEnd(btn);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByTestId("tip")).toHaveTextContent("nada");
    // scroll oculta
    fireEvent.mouseOver(btn);
    expect(screen.getByTestId("tip")).toHaveTextContent("Imprimir listado");
    fireEvent.scroll(document);
    expect(screen.getByTestId("tip")).toHaveTextContent("nada");
  });
});

describe("PhoneMenuPopover", () => {
  it("ofrece Llamar (tel:) y WhatsApp (wa.me con el 34) y cierra al pulsar cualquiera; el fondo cierra, la tarjeta no", () => {
    const onClose = vi.fn();
    const { container } = render(<PhoneMenuPopover phoneMenu={{ tel: "612 34 56 78", x: 300, y: 200 }} onClose={onClose} />);
    const llamar = screen.getByRole("link", { name: /Llamar/ });
    const wa = screen.getByRole("link", { name: /WhatsApp/ });
    expect(llamar.getAttribute("href")).toBe("tel:612 34 56 78");
    expect(wa.getAttribute("href")).toBe("https://wa.me/34612345678");
    expect(wa.getAttribute("target")).toBe("_blank");
    expect(wa.getAttribute("rel")).toBe("noopener noreferrer");
    fireEvent.click(llamar);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(wa.parentElement); // dentro de la tarjeta, no es un enlace
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.firstChild);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("ListeningPopup", () => {
  it("muestra el estado de escucha, el transcript (truncado por el final si es largo), el error y el boton Parar", () => {
    const onStop = vi.fn();
    const largo = "a".repeat(100) + "b".repeat(100);
    render(<ListeningPopup listenText={largo} listenError="No se oye nada" onStop={onStop} />);
    expect(screen.getByText("Escuchando...")).toBeInTheDocument();
    expect(screen.getByText("Reproduce el audio de WhatsApp cerca del microfono")).toBeInTheDocument();
    const t = screen.getByText(/^\.\.\./).textContent;
    expect(t).toBe("..." + largo.slice(-150));
    expect(screen.getByText("No se oye nada")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Parar/ }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
  it("sin transcript ni error no pinta esos bloques", () => {
    render(<ListeningPopup listenText="" listenError={null} onStop={vi.fn()} />);
    expect(screen.queryByText(/^\.\.\./)).toBeNull();
    expect(screen.getByRole("button", { name: /Parar/ })).toBeInTheDocument();
  });
});
