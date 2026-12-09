import { useState, type FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { supabase } from '../lib/supabase';
import { useMarca } from '../auth/MarcaProvider';
import { BRAND, FUENTE } from '../constants/brand';
import {
  btnPrimarioStyle,
  cardStyle,
  headerGradienteStyle,
  inputStyle,
  labelStyle,
  mutedTextStyle,
} from '../styles/shared';
import { ErrorMsg } from '../components/ui';
import { VersionTag } from '../components/VersionTag';

export function Login() {
  const { session, cargando } = useAuth();
  const marca = useMarca();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  const destino = (location.state as { desde?: string } | null)?.desde ?? '/';

  if (!cargando && session) {
    return <Navigate to={destino} replace />;
  }

  async function entrar(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setEnviando(true);
    const { error: err } = await supabase.auth.signInWithPassword({ email, password });
    setEnviando(false);
    if (err) {
      setError(
        'No se pudo iniciar sesión. Revisa el email y la contraseña. Si no tienes cuenta, pide acceso a Javi.',
      );
    }
  }

  return (
    <div
      style={{
        minHeight: 'calc(100dvh - var(--banner-h, 0px))',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: '1.5rem',
      }}
    >
      <div className="anim-card" style={{ ...cardStyle, borderRadius: 20, boxShadow: 'var(--sombra-2)', padding: 0, maxWidth: 420, width: '100%', margin: '0 auto' }}>
        <header style={{ ...headerGradienteStyle, borderRadius: 0, background: 'transparent', padding: '1.5rem 1.5rem 0.25rem' }}>
          <img
            src={marca.logo}
            alt={marca.nombre ?? 'Traza'}
            width={52}
            height={52}
            style={{ width: 52, height: 52, borderRadius: '50%', flexShrink: 0, border: `1px solid ${BRAND.muted}`, background: '#fff' }}
          />
          <div>
            <div style={{ fontFamily: FUENTE.titulo, fontWeight: 600, fontSize: 13, letterSpacing: '0.08em', color: BRAND.primario }}>
              {marca.wordmark.toUpperCase()}
            </div>
            <h1 style={{ fontFamily: FUENTE.titulo, fontWeight: 700, fontSize: 28, lineHeight: 1.1, margin: '2px 0 0' }}>Entrar</h1>
          </div>
        </header>
        <form
          onSubmit={(e) => void entrar(e)}
          style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1.25rem 1.5rem 1.5rem' }}
        >
          <label style={labelStyle}>
            Email
            <input
              type="email"
              style={inputStyle}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
          </label>
          <label style={labelStyle}>
            Contraseña
            <input
              type="password"
              style={inputStyle}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
          {error && <ErrorMsg>{error}</ErrorMsg>}
          <button type="submit" className="btn-shine" style={btnPrimarioStyle} disabled={enviando}>
            {enviando ? 'Entrando…' : 'Entrar'}
          </button>
          <p style={{ ...mutedTextStyle, textAlign: 'center', margin: 0 }}>
            No hay registro público: las cuentas las crea Javi.
          </p>
        </form>
      </div>
      <VersionTag color={BRAND.texto3} style={{ margin: '0.9rem auto 0', display: 'block', textAlign: 'center' }} />
    </div>
  );
}
