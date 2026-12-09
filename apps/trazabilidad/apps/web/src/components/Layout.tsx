import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useMarca } from '../auth/MarcaProvider';
import { SECCIONES, type ClaveSeccion, type Seccion } from '../constants/secciones';
import { I } from './Icons';
import { Cargando } from './ui';
import { VersionTag } from './VersionTag';

// Un icono DISTINTO por sección (antes Recepciones e Informes compartían el mismo).
const ICONO: Record<ClaveSeccion, (typeof I)[keyof typeof I]> = {
  hoy: I.Inicio,
  recepciones: I.Documento,
  cierres: I.Horno,
  controles: I.Termometro,
  incidencias: I.Alerta,
  lotes: I.Caja,
  informes: I.Hoja,
  recetas: I.Copo,
  catalogo: I.Libro,
};

const activoSi = ({ isActive }: { isActive: boolean }) => (isActive ? 'activo' : '');

// Navegación (docs/lenguaje-visual.md §3.3):
//   · escritorio: las 9 SECCIONES como pestañas en la cabecera, sin «Más»
//   · móvil: las marcadas `movil` en la barra inferior, el resto en «Más»
// TODAS las pantallas siguen a un toque o dos; ninguna ruta cambia.
export function Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const marca = useMarca();
  const [masAbierto, setMasAbierto] = useState(false);

  // Al navegar, el menú se cierra solo
  useEffect(() => setMasAbierto(false), [location.pathname]);
  useEffect(() => {
    if (!masAbierto) return;
    const alPulsar = (e: KeyboardEvent) => e.key === 'Escape' && setMasAbierto(false);
    window.addEventListener('keydown', alPulsar);
    return () => window.removeEventListener('keydown', alPulsar);
  }, [masAbierto]);

  async function salir() {
    await supabase.auth.signOut();
    navigate('/login', { replace: true });
  }

  const enPie = SECCIONES.filter((s) => s.movil);
  const fueraDelPie = (s: Seccion) => !s.movil;
  const estaEn = (s: Seccion) => (s.ruta === '/' ? location.pathname === '/' : location.pathname.startsWith(s.ruta));
  const masActivoMovil = SECCIONES.filter(fueraDelPie).some(estaEn) || ['/ayuda', '/historico'].includes(location.pathname);

  // «Más» ahora es SOLO móvil (pie de 4 + «Más»): en escritorio las 8
  // secciones ya son pestañas de la cabecera, sin menú adicional.
  const menuMas = (
    <div className="mas-menu no-imprimir" role="menu" aria-label="Más pantallas">
      {SECCIONES.filter(fueraDelPie).map((s) => (
        <NavLink key={s.ruta} to={s.ruta} role="menuitem" className={activoSi}>
          {ICONO[s.clave]({ s: 20 })}
          {s.nombre}
        </NavLink>
      ))}
      {marca.tieneHistorico && (
        <NavLink to="/historico" role="menuitem" className={activoSi}>
          {I.Buscar({ s: 20 })}
          Histórico
        </NavLink>
      )}
      <NavLink to="/ayuda" role="menuitem" className={activoSi}>
        {I.Ayuda({ s: 20 })}
        Ayuda
      </NavLink>
      <hr />
      <button type="button" role="menuitem" onClick={() => void salir()}>
        {I.Salir({ s: 20 })}
        Salir
      </button>
    </div>
  );

  return (
    <div className="app">
      <header className="barra">
        <div className="barra-inner">
          <NavLink to="/" className="barra-marca" title="Ir al inicio">
            <img src={marca.logo} alt={marca.nombre ?? 'Traza'} width={40} height={40} />
            <span className="barra-wm">
              Traza
              {marca.nombre && <small>{marca.nombre}</small>}
            </span>
          </NavLink>

          <nav className="tabs no-imprimir" aria-label="Pantallas">
            {SECCIONES.map((s) => (
              <NavLink
                key={s.ruta}
                to={s.ruta}
                end={s.ruta === '/'}
                className={(p) => `tab ${activoSi(p)}`}
                aria-label={s.nombre}
                title={s.nombre}
              >
                {ICONO[s.clave]({ s: 18 })}
                <span className="tab__texto">{s.nombre}</span>
              </NavLink>
            ))}
          </nav>

          <div className="barra-acc no-imprimir">
            <VersionTag color="var(--texto-3)" style={{ marginRight: 6 }} />
            <NavLink to="/ayuda" title="Ayuda: cómo se usa Traza" aria-label="Ayuda" className={(p) => `ico-btn ${activoSi(p)}`}>
              {I.Ayuda({ s: 20 })}
            </NavLink>
            <button type="button" title="Salir" aria-label="Salir" className="ico-btn solo-escritorio" onClick={() => void salir()}>
              {I.Salir({ s: 20 })}
            </button>
          </div>
        </div>
      </header>

      <main className="contenido">
        {/* Las pantallas se cargan por separado (React.lazy en App.tsx): la
            cabecera y la nav se pintan ya, y solo el contenido espera. */}
        <Suspense fallback={<Cargando texto="Cargando…" />}>
          <Outlet />
        </Suspense>
      </main>

      <nav className="pie no-imprimir" aria-label="Pantallas">
        {enPie.map((s) => (
          <NavLink key={s.ruta} to={s.ruta} end={s.ruta === '/'} className={activoSi}>
            <span className="cj">{ICONO[s.clave]({ s: 22 })}</span>
            {s.nombre}
          </NavLink>
        ))}
        <button
          type="button"
          className={masActivoMovil || masAbierto ? 'activo' : ''}
          aria-haspopup="menu"
          aria-expanded={masAbierto}
          onClick={() => setMasAbierto((v) => !v)}
        >
          <span className="cj">{I.Mas({ s: 22 })}</span>
          Más
        </button>
      </nav>
      {/* El velo va AQUÍ y no dentro de la cabecera: el backdrop-filter de .barra
          convierte a sus descendientes `fixed` en relativos a ella. */}
      {masAbierto && <div className="mas-velo no-imprimir" onClick={() => setMasAbierto(false)} aria-hidden="true" />}
      {masAbierto && <div className="solo-movil">{menuMas}</div>}
    </div>
  );
}
