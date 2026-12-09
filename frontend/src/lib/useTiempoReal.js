import { useEffect, useRef } from 'react';
import { supabase } from './supabase';

let contador = 0;

// Vuelve a leer los datos cuando cambian las tablas indicadas, por ejemplo cuando
// entra un pago desde otra pantalla o desde Mercado Pago (requiere 09_tiempo_real.sql).
// Supabase solo envía los cambios de filas que el usuario puede ver (RLS).
//
//   tablas: ['pagos', 'cuotas']  o  [{ tabla: 'cuotas', filtro: `prestamo_id=eq.${id}` }]
//   alCambiar: función que recarga (se llama una vez aunque lleguen varios cambios juntos)
export function useTiempoReal(tablas, alCambiar, activo = true) {
  const ref = useRef(alCambiar);
  ref.current = alCambiar;

  const lista = (tablas || []).map((t) => (typeof t === 'string' ? { tabla: t } : t));
  const clave = lista.map((t) => `${t.tabla}:${t.filtro || ''}`).join('|');

  useEffect(() => {
    if (!activo || !clave) return undefined;
    let timer;
    const avisar = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ref.current?.(), 400);   // un pago toca varias tablas a la vez
    };

    const canal = supabase.channel(`tr-${++contador}`);
    clave.split('|').forEach((t) => {
      const [tabla, filtro] = t.split(':');
      canal.on('postgres_changes',
        { event: '*', schema: 'public', table: tabla, ...(filtro ? { filter: filtro } : {}) },
        avisar);
    });
    canal.subscribe();

    // Si la pestaña estuvo en segundo plano pudo perder avisos: al volver, recarga
    const alVolver = () => { if (document.visibilityState === 'visible') avisar(); };
    document.addEventListener('visibilitychange', alVolver);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', alVolver);
      supabase.removeChannel(canal);
    };
  }, [clave, activo]);
}
