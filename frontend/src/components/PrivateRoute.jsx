import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export default function PrivateRoute({ roles, children }) {
  const { perfil, cargando } = useAuth();
  const { pathname } = useLocation();

  if (cargando) return <p className="estado-pantalla" role="status">Cargando…</p>;
  // Visitantes sin sesión que entran a la raíz ven la página pública de sedes
  if (!perfil) return <Navigate to={pathname === '/' ? '/sedes' : '/login'} replace />;
  if (roles && !roles.includes(perfil.rol)) {
    return (
      <div className="pagina">
        <h1>Sin permiso</h1>
        <p className="suave">Tu rol no tiene acceso a esta pantalla.</p>
      </div>
    );
  }
  return children;
}
