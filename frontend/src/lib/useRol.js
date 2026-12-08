import { useAuth } from '../context/AuthContext.jsx';

// El perfil ya lo carga AuthContext al iniciar sesión: no hace falta otra consulta.
export const useRol = () => useAuth().perfil?.rol ?? null;
