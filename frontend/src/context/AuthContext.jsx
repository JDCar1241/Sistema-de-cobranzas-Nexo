import { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { fijarDiasSimulados } from '../lib/fmt';

const AuthContext = createContext(null);

// Cierra la sesión tras este tiempo sin actividad (equipos compartidos en las sedes)
const INACTIVIDAD_MS = 30 * 60 * 1000;
const EVENTOS_ACTIVIDAD = ['mousedown', 'keydown', 'touchstart', 'scroll'];
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(undefined); // undefined = aún cargando
  const [perfil, setPerfil] = useState(null);
  const [aviso, setAviso] = useState('');
  const [diasSimulados, setDiasSimulados] = useState(0);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_evento, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user?.id;
  const email = session?.user?.email;
  const sesionLista = session !== undefined;

  // Carga el rol del usuario desde la tabla perfiles
  useEffect(() => {
    if (!sesionLista) return;
    if (!userId) {
      setPerfil(null);
      return;
    }
    let cancelado = false;
    Promise.all([
      supabase.from('perfiles').select('nombre, rol, sede, activo').eq('id', userId).maybeSingle(),
      // Fecha simulada para pruebas (35_fecha_simulada.sql): antes de mostrar cualquier pantalla
      supabase.from('configuracion').select('valor').eq('clave', 'dias_simulados').maybeSingle(),
    ]).then(([{ data, error }, { data: sim }]) => {
      if (cancelado) return;
      if (error || !data || !data.activo) {
        setAviso('Tu usuario no tiene acceso al sistema. Pide al administrador que lo active.');
        supabase.auth.signOut();
        return;
      }
      const dias = Number(sim?.valor ?? 0);
      fijarDiasSimulados(dias);
      setDiasSimulados(dias);
      setPerfil({ id: userId, email, ...data });
    });
    return () => { cancelado = true; };
  }, [userId, email, sesionLista]);

  // Cierre automático por inactividad
  useEffect(() => {
    if (!perfil) return;
    let t;
    const reiniciar = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        setAviso('Tu sesión se cerró por inactividad. Vuelve a ingresar.');
        supabase.auth.signOut();
      }, INACTIVIDAD_MS);
    };
    reiniciar();
    EVENTOS_ACTIVIDAD.forEach((e) => window.addEventListener(e, reiniciar, { passive: true }));
    return () => {
      clearTimeout(t);
      EVENTOS_ACTIVIDAD.forEach((e) => window.removeEventListener(e, reiniciar));
    };
  }, [perfil]);

  const cargando = session === undefined || (!!userId && !perfil);

  const login = async (email, password) => {
    setAviso('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      throw new Error(
        /invalid login/i.test(error.message)
          ? 'Correo o contraseña incorrectos'
          : 'No se pudo iniciar sesión. Intenta de nuevo.'
      );
    }
  };

  const logout = () => supabase.auth.signOut();

  return (
    <AuthContext.Provider value={{ perfil, cargando, aviso, diasSimulados, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}