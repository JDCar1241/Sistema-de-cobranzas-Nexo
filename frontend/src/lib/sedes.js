import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { useAuth } from '../context/AuthContext.jsx';

// Gerente y administrador ven todas las sedes; el resto, solo la suya.
export const VEN_TODAS = ['administrador', 'gerente'];

let cache = null;

// Lista de sedes [{ codigo, nombre }], cargada una sola vez por sesión
export function useSedes() {
  const [sedes, setSedes] = useState(cache || []);
  useEffect(() => {
    if (cache) return;
    let cancelado = false;
    supabase.from('sedes').select('codigo, nombre').order('nombre').then(({ data }) => {
      if (!data) return;
      cache = data;
      if (!cancelado) setSedes(data);
    });
    return () => { cancelado = true; };
  }, []);
  return sedes;
}

// ¿El usuario actual ve todas las sedes? (para mostrar filtros y columnas de sede)
export function useVeTodas() {
  const { perfil } = useAuth();
  return VEN_TODAS.includes(perfil?.rol);
}

export const nombreSede = (sedes, codigo) =>
  sedes.find((s) => s.codigo === codigo)?.nombre || codigo || 'Sin sede';
