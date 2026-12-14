-- =====================================================================
-- 29 · SIN ABONO MÍNIMO
-- Ejecutar DESPUÉS de 01..28. Se puede ejecutar más de una vez.
--
-- El requerimiento dice "si amortiza una parte" sin fijar un mínimo, así que
-- se quita el 10 % del 25: cualquier abono (mayor que cero) a una cuota
-- vencida detiene la mora hasta el siguiente vencimiento y cuenta como pago
-- para el año que lleva a cobranza judicial.
-- El parámetro se mantiene en 0 (configuracion.abono_minimo_pct): las
-- funciones del 25 ya tratan 0 como "sin mínimo" y no hace falta cambiarlas.
-- =====================================================================

update configuracion
   set valor = 0,
       descripcion = 'Abono mínimo (% de la cuota) para detener la mora y contar como pago para cobranza judicial. 0 = cualquier abono'
 where clave = 'abono_minimo_pct';

notify pgrst, 'reload schema';

-- =====================================================================
-- VERIFICACIÓN:
--   select valor from configuracion where clave = 'abono_minimo_pct';   -- 0
-- =====================================================================
