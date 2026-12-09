// TEST-83 (hallazgo 7, tanda 2): HorarioEditor — el editor del horario semanal
// con auto-save debounced a Notion (FIX-33). Hasta hoy sin ningun test. Lo que
// importa aqui: que el cambio se ve al instante (onSave sincrono), que a Notion
// llega UNA llamada con el cambio real tras 600 ms, que el estado que ve Elena
// dice la verdad (guardando / guardado / error) y que cerrar el editor con un
// cambio pendiente no lo pierde.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";

const h = vi.hoisted(() => ({ saveHorarioDia: vi.fn(async () => ({})) }));
vi.mock("../src/utils/horario.js", () => h);

const { default: HorarioEditor } = await import("../src/components/HorarioEditor.jsx");

const HORARIO = {
  0: { abierto: true, apertura: "09:00", cierre: "14:00", apertura2: null, cierre2: null },
  1: { abierto: true, apertura: "09:00", cierre: "14:00", apertura2: "17:00", cierre2: "20:00" },
  2: { abierto: false, apertura: "", cierre: "", apertura2: null, cierre2: null },
};

function montar(props = {}) {
  const p = { horario: null, lastEdited: null, onSave: vi.fn(), onClose: vi.fn(), ...props };
  const utils = render(<HorarioEditor {...p} />);
  return { ...utils, props: p };
}
const tarjeta = (dia) => screen.getByText(dia).parentElement.parentElement;
const avanzar = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); h.saveHorarioDia.mockReset(); h.saveHorarioDia.mockResolvedValue({}); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("HorarioEditor · estado inicial", () => {
  it("sin horario arranca con L-V abiertos 09:00-14:00 y S-D cerrados", () => {
    const { container } = montar();
    expect(screen.getByText("Horario del Negocio")).toBeInTheDocument();
    expect(screen.getAllByTitle("Marcar como cerrado")).toHaveLength(5);
    expect(screen.getAllByTitle("Marcar como abierto")).toHaveLength(2);
    const horas = container.querySelectorAll('input[type="time"]');
    expect(horas).toHaveLength(10); // 5 dias × 2 tramos
    expect(horas[0].value).toBe("09:00");
    expect(horas[1].value).toBe("14:00");
    expect(screen.getByText("Guardado automatico")).toBeInTheDocument();
    expect(screen.queryByText(/Ultima actualizacion/)).toBeNull();
  });

  it("con horario pinta lo que hay: tramo 2 del martes, miercoles cerrado sin inputs", () => {
    montar({ horario: HORARIO, lastEdited: "2026-09-08T10:00:00Z" });
    expect(within(tarjeta("Martes")).getByText("Tramo 2")).toBeInTheDocument();
    expect(within(tarjeta("Martes")).getByTitle("Eliminar segundo tramo")).toBeInTheDocument();
    expect(within(tarjeta("Lunes")).getByRole("button", { name: /Anadir segundo tramo/ })).toBeInTheDocument();
    expect(tarjeta("Miércoles").querySelectorAll('input[type="time"]')).toHaveLength(0);
    expect(within(tarjeta("Miércoles")).getByTitle("Marcar como abierto")).toBeInTheDocument();
    expect(screen.getByText(/Ultima actualizacion/)).toBeInTheDocument();
  });

  it("si el padre trae un horario nuevo se refleja; con {} no pisa lo local", () => {
    const { rerender, props } = montar({ horario: HORARIO });
    rerender(<HorarioEditor {...props} horario={{ ...HORARIO, 2: { ...HORARIO[2], abierto: true, apertura: "08:00", cierre: "13:00" } }} />);
    expect(within(tarjeta("Miércoles")).getByTitle("Marcar como cerrado")).toBeInTheDocument();
    rerender(<HorarioEditor {...props} horario={{}} />);
    expect(within(tarjeta("Miércoles")).getByTitle("Marcar como cerrado")).toBeInTheDocument();
  });
});

describe("HorarioEditor · auto-save (FIX-33)", () => {
  it("cerrar el lunes: onSave al instante, y a los 600 ms saveHorarioDia(snapshot, 0, {abierto:false}) → 'Guardado en Notion'", async () => {
    let resolver; h.saveHorarioDia.mockImplementationOnce(() => new Promise(r => { resolver = r; }));
    const { props } = montar({ horario: HORARIO });
    fireEvent.click(within(tarjeta("Lunes")).getByTitle("Marcar como cerrado"));
    expect(props.onSave).toHaveBeenCalledTimes(1);
    expect(props.onSave.mock.calls[0][0][0]).toMatchObject({ abierto: false, apertura: "09:00" });
    expect(h.saveHorarioDia).not.toHaveBeenCalled();
    await avanzar(600);
    expect(h.saveHorarioDia).toHaveBeenCalledTimes(1);
    const [snapshot, dia, changes] = h.saveHorarioDia.mock.calls[0];
    expect(dia).toBe(0);
    expect(changes).toEqual({ abierto: false });
    expect(snapshot[0].abierto).toBe(false);
    expect(snapshot[1]).toEqual(HORARIO[1]);
    expect(screen.getByText("Guardando en Notion...")).toBeInTheDocument();
    await act(async () => { resolver({}); });
    expect(screen.getByText("Guardado en Notion")).toBeInTheDocument();
  });

  it("si Notion falla, el estado dice 'Error al guardar — reintenta' en vez de un falso guardado", async () => {
    h.saveHorarioDia.mockRejectedValueOnce(new Error("503"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    montar({ horario: HORARIO });
    fireEvent.change(within(tarjeta("Lunes")).getAllByDisplayValue("09:00")[0], { target: { value: "10:00" } });
    await avanzar(600);
    expect(h.saveHorarioDia).toHaveBeenCalledWith(expect.objectContaining({ 0: expect.objectContaining({ apertura: "10:00" }) }), 0, { apertura: "10:00" });
    expect(screen.getByText("Error al guardar — reintenta")).toBeInTheDocument();
  });

  it("dos cambios seguidos en menos de 600 ms → UNA sola llamada con el ultimo cambio y el snapshot acumulado", async () => {
    montar({ horario: HORARIO });
    const inputs = () => tarjeta("Lunes").querySelectorAll('input[type="time"]');
    fireEvent.change(inputs()[0], { target: { value: "10:00" } });
    await avanzar(300);
    fireEvent.change(inputs()[1], { target: { value: "15:00" } });
    await avanzar(300);
    expect(h.saveHorarioDia).not.toHaveBeenCalled(); // el segundo cambio reinicio el debounce
    await avanzar(300);
    expect(h.saveHorarioDia).toHaveBeenCalledTimes(1);
    const [snapshot, , changes] = h.saveHorarioDia.mock.calls[0];
    expect(changes).toEqual({ cierre: "15:00" });
    expect(snapshot[0]).toMatchObject({ apertura: "10:00", cierre: "15:00" });
  });

  it("desmontar con un cambio pendiente lo guarda igualmente (no se pierde al cerrar rapido)", async () => {
    const { unmount } = montar({ horario: HORARIO });
    fireEvent.click(within(tarjeta("Lunes")).getByTitle("Marcar como cerrado"));
    expect(h.saveHorarioDia).not.toHaveBeenCalled();
    unmount();
    expect(h.saveHorarioDia).toHaveBeenCalledWith(expect.anything(), 0, { abierto: false });
  });
});

describe("HorarioEditor · segundo tramo", () => {
  it("añadir el tramo 2 arranca en el cierre del tramo 1 y hasta las 19:00; eliminarlo lo vacia", async () => {
    montar({ horario: HORARIO });
    fireEvent.click(within(tarjeta("Lunes")).getByRole("button", { name: /Anadir segundo tramo/ }));
    expect(within(tarjeta("Lunes")).getByText("Tramo 2")).toBeInTheDocument();
    await avanzar(600);
    expect(h.saveHorarioDia).toHaveBeenLastCalledWith(expect.anything(), 0, { apertura2: "14:00", cierre2: "19:00" });
    fireEvent.click(within(tarjeta("Lunes")).getByTitle("Eliminar segundo tramo"));
    expect(within(tarjeta("Lunes")).queryByText("Tramo 2")).toBeNull();
    await avanzar(600);
    expect(h.saveHorarioDia).toHaveBeenLastCalledWith(expect.anything(), 0, { apertura2: "", cierre2: "" });
  });

  it("un tramo 2 que empieza antes del cierre del 1 muestra el aviso de solape", () => {
    montar({ horario: HORARIO });
    const inputs = tarjeta("Martes").querySelectorAll('input[type="time"]');
    fireEvent.change(inputs[2], { target: { value: "13:00" } }); // apertura2 < cierre 14:00
    expect(screen.getByText("El segundo tramo debe empezar despues del cierre del primero")).toBeInTheDocument();
    fireEvent.change(tarjeta("Martes").querySelectorAll('input[type="time"]')[2], { target: { value: "16:00" } });
    expect(screen.queryByText(/segundo tramo debe empezar/)).toBeNull();
  });
});

describe("HorarioEditor · cerrar", () => {
  it("la ✕ de la cabecera y el fondo llaman a onClose; el click dentro de la tarjeta no", () => {
    const { container, props } = montar({ horario: HORARIO });
    fireEvent.click(screen.getByText("Horario del Negocio"));
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "✕" })[0]);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.firstChild);
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });
});
