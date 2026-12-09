// TEST-83 (hallazgo 7, tanda 2): AuthContext y LoginScreen — la puerta de
// entrada de la app. Sin test hasta hoy. Se ejercitan con el SDK de Supabase
// mockeado (el modulo real exporta `supabase === null` bajo vitest, lo que da
// gratis el caso "sin configurar" en el describe final).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, renderHook, waitFor } from "@testing-library/react";

const sb = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(),
    signInWithOtp: vi.fn(),
    signOut: vi.fn(),
  },
}));
vi.mock("../src/lib/supabase.js", () => ({ supabase: sb, getAuthToken: vi.fn() }));
const perf = vi.hoisted(() => ({ marcarPerf: vi.fn() }));
vi.mock("../src/lib/perf.js", () => perf);

const { AuthProvider, useAuth } = await import("../src/context/AuthContext.jsx");
const { default: LoginScreen } = await import("../src/components/LoginScreen.jsx");

const SESION = { user: { id: "u1", email: "admin@example.com" }, access_token: "t" };
let listener, unsubscribe;
beforeEach(() => {
  Object.values(sb.auth).forEach(f => f.mockReset());
  unsubscribe = vi.fn();
  sb.auth.onAuthStateChange.mockImplementation((cb) => { listener = cb; return { data: { subscription: { unsubscribe } } }; });
  sb.auth.getSession.mockResolvedValue({ data: { session: SESION } });
  sb.auth.signInWithOtp.mockResolvedValue({ error: null });
  sb.auth.signOut.mockResolvedValue({ error: null });
  perf.marcarPerf.mockClear();
});
afterEach(cleanup);

const wrapper = ({ children }) => <AuthProvider>{children}</AuthProvider>;

describe("AuthContext", () => {
  it("arranca cargando, resuelve la sesion guardada y expone user; marca el hito 'sesion'", async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.loading).toBe(true);
    expect(result.current.session).toBeNull();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session).toBe(SESION);
    expect(result.current.user).toEqual(SESION.user);
    expect(perf.marcarPerf).toHaveBeenCalledWith("sesion");
  });

  it("onAuthStateChange actualiza la sesion (login por magic link / logout) y al desmontar se desuscribe", async () => {
    const { result, unmount } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => { listener("SIGNED_OUT", null); });
    expect(result.current.session).toBeNull();
    expect(result.current.user).toBeNull();
    const otra = { user: { id: "u2" } };
    act(() => { listener("SIGNED_IN", otra); });
    expect(result.current.session).toBe(otra);
    expect(unsubscribe).not.toHaveBeenCalled();
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("si getSession falla, deja de cargar sin sesion (va al login, no se queda colgado)", async () => {
    sb.auth.getSession.mockRejectedValueOnce(new Error("red"));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session).toBeNull();
    expect(perf.marcarPerf).toHaveBeenCalledWith("sesion");
  });

  it("signIn normaliza el email y pide el magic link SIN crear usuarios nuevos", async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.signIn("  Usuario3@EXAMPLE.COM "); });
    expect(sb.auth.signInWithOtp).toHaveBeenCalledWith({
      email: "usuario3@example.com",
      options: { emailRedirectTo: window.location.origin, shouldCreateUser: false },
    });
  });

  it("signIn propaga el error del payload de Supabase; signOut llama al SDK", async () => {
    sb.auth.signInWithOtp.mockResolvedValueOnce({ error: new Error("Signups not allowed for otp") });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await expect(result.current.signIn("x@y.z")).rejects.toThrow(/not allowed/);
    await act(async () => { await result.current.signOut(); });
    expect(sb.auth.signOut).toHaveBeenCalledTimes(1);
  });

  it("useAuth fuera del provider lanza con el nombre del provider", () => {
    const silencio = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useAuth())).toThrow(/useAuth debe usarse dentro de AuthProvider/);
    silencio.mockRestore();
  });
});

describe("LoginScreen", () => {
  const montar = (signIn = vi.fn(async () => {})) => {
    // useAuth real, provider real: signIn se inyecta a traves del SDK mockeado
    render(<AuthProvider><LoginScreen /></AuthProvider>);
    return signIn;
  };
  const input = () => screen.getByPlaceholderText("tu@email.com");
  const boton = () => screen.getByRole("button", { name: /Enviar enlace|Enviando/ });

  it("pinta el logo y arranca con el boton deshabilitado hasta que hay email", () => {
    montar();
    expect(screen.getByRole("heading", { name: "Vynia Gestión" })).toBeInTheDocument();
    expect(screen.getByAltText("Vynia").getAttribute("src")).toBe("/logo-vynia-redondo.png");
    expect(screen.getByLabelText("Email")).toBe(input());
    expect(boton()).toBeDisabled();
    fireEvent.change(input(), { target: { value: "usuario3@example.com" } });
    expect(boton()).toBeEnabled();
  });

  it("enviar: 'Enviando...' mientras pende, y luego 'Revisa tu email' con el email escrito", async () => {
    let resolver; sb.auth.signInWithOtp.mockImplementationOnce(() => new Promise(r => { resolver = r; }));
    montar();
    fireEvent.change(input(), { target: { value: "usuario3@example.com" } });
    fireEvent.click(boton());
    await waitFor(() => expect(screen.getByRole("button", { name: "Enviando..." })).toBeDisabled());
    expect(input()).toBeDisabled();
    await act(async () => { resolver({ error: null }); });
    expect(screen.getByText("Revisa tu email")).toBeInTheDocument();
    expect(screen.getByText("usuario3@example.com")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("tu@email.com")).toBeNull();
    expect(sb.auth.signInWithOtp.mock.calls[0][0].email).toBe("usuario3@example.com");
  });

  it.each([
    ["Signups not allowed for otp", "Este email no está autorizado para acceder."],
    ["Too many requests", "Demasiados intentos. Vuelve a intentarlo en unos minutos."],
    ["Failed to fetch", "Error de red. Comprueba tu conexión e inténtalo de nuevo."],
    ["Boom", "No se pudo enviar el enlace. Inténtalo de nuevo."],
  ])("traduce el error de Supabase «%s» a un mensaje util en role=alert", async (msg, esperado) => {
    sb.auth.signInWithOtp.mockResolvedValueOnce({ error: new Error(msg) });
    montar();
    fireEvent.change(input(), { target: { value: "x@y.z" } });
    fireEvent.click(boton());
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(esperado));
    expect(boton()).toBeEnabled(); // se puede reintentar
    expect(screen.queryByText("Revisa tu email")).toBeNull();
  });
});

describe("AuthContext sin Supabase configurado (el modulo real bajo vitest)", () => {
  it("loading pasa a false sin llamar a nada, signIn avisa y signOut no lanza", async () => {
    vi.resetModules();
    vi.doMock("../src/lib/supabase.js", () => ({ supabase: null, getAuthToken: vi.fn() }));
    const { AuthProvider: P, useAuth: u } = await import("../src/context/AuthContext.jsx");
    const { result } = renderHook(() => u(), { wrapper: ({ children }) => <P>{children}</P> });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session).toBeNull();
    await expect(result.current.signIn("a@b.c")).rejects.toThrow("Autenticación no configurada");
    await expect(result.current.signOut()).resolves.toBeUndefined();
    vi.doUnmock("../src/lib/supabase.js");
  });
});
