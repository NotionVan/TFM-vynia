import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from './AuthProvider';
import { Cargando } from '../components/ui';

export function RequireAuth() {
  const { session, cargando } = useAuth();
  const location = useLocation();

  if (cargando) {
    return <Cargando texto="Comprobando sesión…" />;
  }
  if (!session) {
    return <Navigate to="/login" replace state={{ desde: location.pathname }} />;
  }
  return <Outlet />;
}
