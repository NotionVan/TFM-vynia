import { useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";

function translateError(err) {
  const msg = String(err?.message || "").toLowerCase();
  if (
    msg.includes("not allowed") ||
    msg.includes("signup") ||
    msg.includes("not exist") ||
    msg.includes("not authorized") ||
    msg.includes("user not found")
  ) {
    return "Este email no está autorizado para acceder.";
  }
  if (msg.includes("rate") || msg.includes("too many")) {
    return "Demasiados intentos. Vuelve a intentarlo en unos minutos.";
  }
  if (msg.includes("network") || msg.includes("fetch") || msg.includes("failed")) {
    return "Error de red. Comprueba tu conexión e inténtalo de nuevo.";
  }
  return "No se pudo enviar el enlace. Inténtalo de nuevo.";
}

export default function LoginScreen() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!email || sending) return;
    setSending(true);
    setError(null);
    try {
      await signIn(email);
      setSent(true);
    } catch (err) {
      setError(translateError(err));
    } finally {
      setSending(false);
    }
  }

  const btnDisabled = sending || !email;

  return (
    <div
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background:
          "radial-gradient(ellipse at top left, rgba(162,194,208,0.25), transparent 50%), radial-gradient(ellipse at bottom right, rgba(225,242,252,0.4), transparent 50%), #EFE9E4",
        padding: 24,
        fontFamily: "Inter, system-ui, sans-serif",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 420,
          background: "#fff",
          borderRadius: 24,
          padding: "40px 32px",
          boxShadow: "0 12px 40px rgba(27,28,57,0.08)",
          border: "1px solid rgba(162,194,208,0.25)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 20 }}>
          <img
            src="/logo-vynia-redondo.png"
            alt="Vynia"
            style={{ width: 80, height: 80, objectFit: "contain" }}
          />
        </div>
        <h1
          style={{
            textAlign: "center",
            fontFamily: "'Roboto Condensed', sans-serif",
            fontSize: 30,
            fontWeight: 700,
            color: "#1B1C39",
            margin: "0 0 6px",
            letterSpacing: "-0.01em",
          }}
        >
          Vynia Gestión
        </h1>
        <p
          style={{
            textAlign: "center",
            color: "#4F6867",
            fontSize: 14,
            margin: "0 0 32px",
          }}
        >
          Accede con tu email autorizado
        </p>

        {sent ? (
          <div
            style={{
              padding: "20px 18px",
              borderRadius: 14,
              background: "#E1F2FC",
              color: "#1B1C39",
              fontSize: 14,
              textAlign: "center",
              lineHeight: 1.55,
              border: "1px solid rgba(162,194,208,0.5)",
            }}
          >
            <strong style={{ display: "block", marginBottom: 6, color: "#4F6867" }}>
              Revisa tu email
            </strong>
            Te hemos enviado un enlace a <strong>{email}</strong>. Haz click en él para entrar.
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate>
            <label
              style={{
                display: "block",
                fontSize: 13,
                color: "#4F6867",
                marginBottom: 8,
                fontWeight: 500,
              }}
              htmlFor="login-email"
            >
              Email
            </label>
            <input
              id="login-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="tu@email.com"
              required
              autoFocus
              autoComplete="email"
              disabled={sending}
              style={{
                width: "100%",
                padding: "14px 16px",
                border: "1.5px solid #A2C2D0",
                borderRadius: 12,
                fontSize: 16,
                outline: "none",
                fontFamily: "inherit",
                background: "#fff",
                color: "#1B1C39",
                boxSizing: "border-box",
              }}
            />
            {error && (
              <div
                role="alert"
                style={{
                  marginTop: 12,
                  padding: "10px 14px",
                  borderRadius: 10,
                  background: "#FDECEC",
                  color: "#C62828",
                  fontSize: 13,
                  lineHeight: 1.45,
                }}
              >
                {error}
              </div>
            )}
            <button
              type="submit"
              disabled={btnDisabled}
              style={{
                width: "100%",
                marginTop: 20,
                padding: "14px 16px",
                background: btnDisabled ? "#A2C2D0" : "#4F6867",
                color: "#fff",
                border: "none",
                borderRadius: 12,
                fontSize: 16,
                fontWeight: 600,
                cursor: btnDisabled ? "not-allowed" : "pointer",
                fontFamily: "'Roboto Condensed', sans-serif",
                letterSpacing: "0.01em",
                transition: "background 0.15s ease",
              }}
            >
              {sending ? "Enviando..." : "Enviar enlace"}
            </button>
            <p
              style={{
                textAlign: "center",
                marginTop: 24,
                fontSize: 12,
                color: "#A2C2D0",
              }}
            >
              Solo para usuarias autorizadas de Vynia
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
