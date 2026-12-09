import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { soles, fecha, hoyLima, METODO } from '../lib/fmt';

// Pago adelantado total o parcial (supabase/08_pago_adelantado.sql).
// La base de datos hace todo el cálculo: aquí solo se pide la simulación y se confirma.
export const MODALIDADES = {
  total: 'Cancelar todo',
  reducir_cuota: 'Reducir la cuota',
  reducir_plazo: 'Reducir el plazo',
};
const AYUDA = {
  total: 'Paga hoy todo lo que debe, sin los intereses de los meses que faltan.',
  reducir_cuota: 'Mantiene el número de cuotas y baja el monto de cada una.',
  reducir_plazo: 'Mantiene la cuota y termina de pagar antes (menos intereses).',
};

const limpiarImporte = (v) => v.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');

export default function PagoAdelantado({ prestamoId, onRegistrado }) {
  const hoy = hoyLima();
  const [modalidad, setModalidad] = useState('reducir_cuota');
  const [importe, setImporte] = useState('');
  const [fechaPago, setFechaPago] = useState(hoy);
  const [metodo, setMetodo] = useState('efectivo');
  const [plan, setPlan] = useState(null);
  const [aviso, setAviso] = useState('');
  const [calculando, setCalculando] = useState(false);
  const [confirmar, setConfirmar] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');

  const esTotal = modalidad === 'total';
  const n = Number(importe);

  // Simulación en vivo (con pausa para no consultar en cada tecla)
  useEffect(() => {
    setPlan(null); setAviso(''); setConfirmar(false); setError('');
    if (!fechaPago || fechaPago > hoy) { setAviso('La fecha no puede ser futura.'); return; }
    if (!esTotal && !(n > 0)) return;
    let cancelado = false;
    const t = setTimeout(async () => {
      setCalculando(true);
      const { data, error: e } = await supabase.rpc('simular_adelanto', {
        p_prestamo_id: prestamoId,
        p_importe: esTotal ? null : Math.round(n * 100) / 100,
        p_fecha: fechaPago,
        p_modalidad: modalidad,
      });
      if (cancelado) return;
      setCalculando(false);
      if (e) {
        // PGRST202: la función no existe todavía en la base
        setAviso(e.code === 'PGRST202' ? 'Falta ejecutar supabase/08_pago_adelantado.sql en Supabase.' : e.message);
        return;
      }
      setPlan(data);
    }, 350);
    return () => { cancelado = true; clearTimeout(t); };
  }, [prestamoId, modalidad, importe, fechaPago, esTotal, n, hoy]);

  async function registrar() {
    setError('');
    setGuardando(true);
    const { data: adelantoId, error: e } = await supabase.rpc('registrar_adelanto', {
      p_prestamo_id: prestamoId,
      p_importe: esTotal ? null : Math.round(n * 100) / 100,
      p_fecha: fechaPago,
      p_metodo: metodo,
      p_modalidad: modalidad,
    });
    if (e) {
      setGuardando(false);
      setConfirmar(false);
      return setError(e.code === '42501' ? 'Tu rol no tiene permiso para registrar adelantos.' : e.message);
    }
    const { data: ad } = await supabase.from('adelantos')
      .select('codigo, pago_id, importe, saldo_despues, ahorro_intereses').eq('id', adelantoId).single();
    setGuardando(false);
    setImporte(''); setPlan(null); setConfirmar(false);
    onRegistrado?.({ id: adelantoId, ...ad });
  }

  return (
    <>
      <section className="bloque">
        <h2>2. Tipo de adelanto</h2>
        <div className="segmentado" role="group" aria-label="Tipo de adelanto">
          {Object.entries(MODALIDADES).map(([v, t]) => (
            <button key={v} type="button" className={modalidad === v ? 'activo' : ''}
              aria-pressed={modalidad === v} onClick={() => setModalidad(v)}>{t}</button>
          ))}
        </div>
        <p className="ayuda">{AYUDA[modalidad]}</p>
      </section>

      <section className="bloque">
        <h2>3. Pago</h2>
        <div className="grid-3">
          <div className="campo">
            <label htmlFor="ad_importe">Importe (S/)</label>
            {esTotal ? (
              <input id="ad_importe" readOnly value={plan ? Number(plan.importe).toFixed(2) : ''}
                placeholder={calculando ? 'Calculando…' : ''} />
            ) : (
              <input id="ad_importe" inputMode="decimal" placeholder="0.00" value={importe}
                onChange={(e) => setImporte(limpiarImporte(e.target.value))} />
            )}
          </div>
          <div className="campo">
            <label htmlFor="ad_fecha">Fecha de pago</label>
            <input id="ad_fecha" type="date" max={hoy} value={fechaPago} onChange={(e) => setFechaPago(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="ad_metodo">Método</label>
            <select id="ad_metodo" value={metodo} onChange={(e) => setMetodo(e.target.value)}>
              {Object.entries(METODO).filter(([v]) => v !== 'mercado_pago')
                .map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
          </div>
        </div>
        {calculando && <p className="ayuda">Calculando…</p>}
        {aviso && <div className="alerta alerta-aviso" role="status">{aviso}</div>}
      </section>

      {plan && (
        <section className="bloque">
          <h2>4. Resultado</h2>
          <div className="resumen">
            <div className="resumen-item">
              <span className="suave chico">Debía</span><strong>{soles(plan.saldo_antes)}</strong>
            </div>
            <div className="resumen-item">
              <span className="suave chico">Paga hoy</span><strong>{soles(plan.importe)}</strong>
            </div>
            <div className="resumen-item">
              <span className="suave chico">Quedará debiendo</span><strong>{soles(plan.saldo_despues)}</strong>
            </div>
            <div className="resumen-item">
              <span className="suave chico">Ahorro en intereses</span>
              <strong className="txt-ok">{soles(plan.ahorro_intereses)}</strong>
            </div>
          </div>

          {Number(plan.vencido) > 0 && (
            <p className="ayuda">
              Incluye {soles(plan.vencido)} de {plan.vencidas.length === 1 ? 'una cuota vencida' : `${plan.vencidas.length} cuotas vencidas`},
              que se pagan primero.
            </p>
          )}
          {esTotal ? (
            <p className="ayuda">Monto para cancelar las cuotas por vencer: {soles(plan.monto_cancelacion)}. El préstamo queda cancelado.</p>
          ) : (
            <p className="ayuda">
              Cuotas pendientes: {plan.cuotas_antes} → <strong>{plan.cuotas_despues}</strong> ·
              Cuota: {soles(plan.cuota_antes)} → <strong>{soles(plan.cuota_despues)}</strong>
            </p>
          )}

          {!esTotal && plan.cronograma.length > 0 && (
            <div className="tabla-wrap">
              <table className="tabla">
                <thead><tr><th>Cuota</th><th>Vence</th><th>Nuevo monto</th></tr></thead>
                <tbody>
                  {plan.cronograma.map((c) => (
                    <tr key={c.numero}><td>{c.numero}</td><td>{fecha(c.fecha_vencimiento)}</td><td>{soles(c.monto)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {error && <div className="alerta alerta-error" role="alert">{error}</div>}

      <div className="acciones">
        {!confirmar ? (
          <button type="button" className="btn btn-auto" disabled={!plan || calculando}
            onClick={() => setConfirmar(true)}>
            {esTotal ? 'Cancelar el préstamo' : 'Registrar adelanto'}
          </button>
        ) : (
          <>
            <span className="suave" style={{ alignSelf: 'center' }}>
              ¿Confirmas el pago de {soles(plan?.importe)}? No se puede deshacer.
            </span>
            <button type="button" className="btn btn-auto" disabled={guardando} onClick={registrar}>
              {guardando ? 'Registrando…' : 'Sí, registrar'}
            </button>
            <button type="button" className="btn btn-sec btn-auto" disabled={guardando}
              onClick={() => setConfirmar(false)}>No</button>
          </>
        )}
      </div>
    </>
  );
}
