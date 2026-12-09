import { lazy, useEffect, useRef } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { MarcaProvider, useMarca } from './auth/MarcaProvider';
import { RequireAuth } from './auth/RequireAuth';
import { BannerActualizacion } from './components/BannerActualizacion';
import { Layout } from './components/Layout';
import { Dashboard } from './pages/Dashboard';
import { Login } from './pages/Login';
import { Cargando } from './components/ui';

// Login y Dashboard van en el bundle inicial: son las dos primeras pantallas
// que ve cualquiera. El resto se carga al entrar en cada pestaña, para que
// abrir la app (o una URL directa) no obligue a descargar y ejecutar el código
// de las demás pantallas. El fallback de Suspense lo pone Layout, que así
// pinta cabecera y nav de inmediato.
//
// Las páginas usan export nombrado, de ahí el `.then` para adaptarlo al
// `default` que espera React.lazy.

const CLAVE_RECARGA = 'traza:recarga-tras-despliegue';

// Si Elena tiene la pestaña abierta cuando se despliega, los trozos de las
// páginas cambian de nombre (llevan un hash) y el que su navegador tiene
// apuntado deja de existir: el `import()` revienta y el ErrorBoundary le pinta
// «Algo ha fallado», que no le dice nada y no es culpa suya. Pasó el 8-sep en
// la pestaña Informes tras varios despliegues seguidos.
//
// Aquí se recarga UNA vez y en silencio, que es lo que arregla el caso real.
// La marca en sessionStorage impide el bucle si el fallo fuese de verdad —
// sin red, por ejemplo — y se limpia en cuanto una página carga bien, para
// que el siguiente despliegue vuelva a poder recargar.
// El `any` es el que exige la firma de React.lazy: cualquier otra cosa
// (unknown, never, object) rompe por varianza en las props.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pagina<T extends ComponentType<any>>(carga: () => Promise<{ default: T }>) {
  return lazy(() =>
    carga().then(
      (modulo) => {
        try {
          sessionStorage.removeItem(CLAVE_RECARGA);
        } catch {
          /* sin sessionStorage (modo privado): no pasa nada */
        }
        return modulo;
      },
      (error: unknown) => {
        // Si no podemos leer la marca, asumimos que ya se recargó: mejor
        // enseñar el error una vez que arriesgar un bucle de recargas.
        let yaRecargado = true;
        try {
          yaRecargado = sessionStorage.getItem(CLAVE_RECARGA) === '1';
          if (!yaRecargado) sessionStorage.setItem(CLAVE_RECARGA, '1');
        } catch {
          /* idem */
        }
        if (yaRecargado) throw error;
        window.location.reload();
        // No resuelve nunca: la página se está recargando.
        return new Promise<{ default: T }>(() => {});
      },
    ),
  );
}

// Los `carga*` se guardan con nombre (en vez de pasarse en línea a `pagina()`)
// para que la precarga en ocio de más abajo (PrecargaPestanas) pueda llamar
// exactamente a la MISMA función `import()`: Vite deduplica por especificador
// de módulo, así que reutilizar la función —no repetir el `import('./pages/X')`
// en otro sitio— es lo que garantiza que no se genere un chunk aparte.
const cargaCatalogo = () => import('./pages/Catalogo').then((m) => ({ default: m.Catalogo }));
const cargaRecetas = () => import('./pages/Recetas').then((m) => ({ default: m.Recetas }));
const cargaRecepciones = () => import('./pages/Recepciones').then((m) => ({ default: m.Recepciones }));
const cargaCierres = () => import('./pages/Cierres').then((m) => ({ default: m.Cierres }));
const cargaControles = () => import('./pages/Controles').then((m) => ({ default: m.Controles }));
const cargaIncidencias = () => import('./pages/Incidencias').then((m) => ({ default: m.Incidencias }));
const cargaLotes = () => import('./pages/Lotes').then((m) => ({ default: m.Lotes }));
const cargaInformes = () => import('./pages/Informes').then((m) => ({ default: m.Informes }));
const cargaHistorico = () => import('./pages/Historico').then((m) => ({ default: m.Historico }));
const cargaAyuda = () => import('./pages/Ayuda').then((m) => ({ default: m.Ayuda }));

const Catalogo = pagina(cargaCatalogo);
const Recetas = pagina(cargaRecetas);
const Recepciones = pagina(cargaRecepciones);
const Cierres = pagina(cargaCierres);
const Controles = pagina(cargaControles);
const Incidencias = pagina(cargaIncidencias);
const Lotes = pagina(cargaLotes);
const Informes = pagina(cargaInformes);
const Historico = pagina(cargaHistorico);
const Ayuda = pagina(cargaAyuda);

// Las pestañas principales: todas las que carga `pagina()` arriba. Tras el
// login (sesión presente), en un rato de ocio del navegador se dispara su
// `import()` para que el primer clic en cada una no tenga que esperar a que
// llegue el chunk — el código ya está en caché del navegador. `Login` y
// `Dashboard` no están porque ya van en el bundle inicial (ver comentario de
// arriba); `_Galeria` no está porque es solo de desarrollo.
const CARGAS_PESTANAS_PRINCIPALES: (() => Promise<unknown>)[] = [
  cargaCatalogo,
  cargaRecetas,
  cargaRecepciones,
  cargaCierres,
  cargaControles,
  cargaIncidencias,
  cargaLotes,
  cargaInformes,
  cargaHistorico,
  cargaAyuda,
];

// `requestIdleCallback` no existe en todos los navegadores (Safari, notable):
// con `setTimeout` de fallback, la precarga igual ocurre, solo que sin
// esperar a que el navegador esté realmente ocioso.
function enOcio(fn: () => void): void {
  const ric = window.requestIdleCallback;
  if (typeof ric === 'function') ric(() => fn());
  else window.setTimeout(fn, 1);
}

// Dispara la precarga UNA vez por sesión iniciada (no en cada render, ni de
// nuevo si `session` cambia de un objeto a otro con el mismo usuario — el
// `ref` es la guarda). No pinta nada: vive dentro de AuthProvider solo para
// leer `session` con `useAuth()`.
function PrecargaPestanas() {
  const { session } = useAuth();
  const disparada = useRef(false);
  useEffect(() => {
    if (!session || disparada.current) return;
    disparada.current = true;
    enOcio(() => {
      for (const cargar of CARGAS_PESTANAS_PRINCIPALES) {
        // Los rechazos (sin red, sesión caducada a mitad) no deben verse: si
        // hace falta esa pestaña, `React.lazy` la volverá a pedir al
        // navegar, con su Suspense y su manejo de error normales.
        cargar().catch(() => {});
      }
    });
  }, [session]);
  return null;
}

// Galería de desarrollo de components/ui/ (rediseño v2, fase 1): SOLO en dev.
// import.meta.env.DEV es una constante que Vite sustituye en build time, así
// que en producción esta rama es código muerto — el chunk de _Galeria.tsx no
// queda enlazado desde ningún camino alcanzable (verificado con `npm run
// build`: no aparece en dist/, ver el informe de la fase).
const Galeria = import.meta.env.DEV
  ? pagina(() => import('./pages/_Galeria').then((m) => ({ default: m.Galeria })))
  : null;

// El histórico de Nutrigestión es el export de la plataforma anterior de Vynia:
// solo existe para ese obrador. Para cualquier otro no hay pestaña, ni enlace,
// ni ruta (entrar por URL directa devuelve a Hoy).
function SoloConHistorico({ children }: { children: ReactNode }) {
  const marca = useMarca();
  if (!marca.resuelta) return <Cargando texto="Cargando…" />;
  if (!marca.tieneHistorico) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <AuthProvider>
      <PrecargaPestanas />
      <MarcaProvider>
      <BannerActualizacion />
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          {Galeria ? <Route path="/_galeria" element={<Galeria />} /> : null}
          <Route element={<RequireAuth />}>
            <Route element={<Layout />}>
              <Route index element={<Dashboard />} />
              <Route path="catalogo" element={<Catalogo />} />
              <Route path="recetas" element={<Recetas />} />
              <Route path="recepciones" element={<Recepciones />} />
              <Route path="cierres" element={<Cierres />} />
              <Route path="controles" element={<Controles />} />
              <Route path="incidencias" element={<Incidencias />} />
              <Route path="lotes" element={<Lotes />} />
              <Route path="informes" element={<Informes />} />
              <Route path="historico" element={<SoloConHistorico><Historico /></SoloConHistorico>} />
              <Route path="ayuda" element={<Ayuda />} />
            </Route>
          </Route>
          <Route path="*" element={<p className="vacio">Página no encontrada.</p>} />
        </Routes>
      </BrowserRouter>
      </MarcaProvider>
    </AuthProvider>
  );
}
