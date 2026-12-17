import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { soles, fecha, hoyLima, METODO, METODOS_ACTUALES, cobrado, descargarCsv, estadoTexto } from '../lib/fmt';
import { traerTodo } from '../lib/traerTodo';
import { useVeTodas } from '../lib/sedes';
import SelectorSede from '../components/SelectorSede.jsx';
import CampoFecha from '../components/CampoFecha.jsx';

export default function Reportes() {
  const hoy = hoyLima();
  const [tipo, setTipo] = useState('pagos');
  const [desde, setDesde] = useState(hoy.slice(0, 8) + '01');
  const [hasta, setHasta] = useState(hoy);
  const [estado, setEstado] = useState('todos');
  const veTodas = useVeTodas();
  const [sede, setSede] = useState('');
  const [pagos, setPagos] = useState([]);
  const [saldos, setSaldos] = useState([]);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelado = false;
    (async () => {
      setCargando(true);
      setError('');
      if (tipo === 'pagos') {
        if (!desde || !hasta || desde > hasta) {
          setError('Revisa el periodo: la fecha inicial debe ser anterior a la final.');
          setPagos([]); setCargando(false); return;
        }
        const { data, error: e } = await traerTodo(() => {
          // !inner: con sede elegida, solo pagos de préstamos de clientes de esa sede
          let c = supabase
            .from('pagos')
            .select('codigo, importe, mora, fecha_pago, metodo, prestamos!inner(codigo, clientes!inner(nombre_mostrar, sede)), cuotas(numero)')
            .gte('fecha_pago', desde).lte('fecha_pago', hasta)
            .order('fecha_pago', { ascending: false })
            .order('codigo', { ascending: false });
          if (sede) c = c.eq('prestamos.clientes.sede', sede);
          return c;
        });
        if (cancelado) return;
        if (e) setError('No se pudo generar el reporte.'); else setPagos(data || []);
      } else {
        const { data, error: e } = await traerTodo(() => {
          let c = supabase
            .from('v_prestamos')
            .select('codigo, cliente, saldo_pendiente, saldo_vencido, estado_actual, primer_vencimiento_pendiente, total_a_pagar')
            .gt('saldo_pendiente', 0)
            .order('saldo_pendiente', { ascending: false })
            .order('codigo');
          // Es un reporte de deuda: los de cobranza judicial también deben (estado interno 'extrajudicial')
          c = estado !== 'todos' ? c.eq('estado_actual', estado) : c.in('estado_actual', ['vigente', 'vencido', 'extrajudicial']);
          if (sede) c = c.eq('sede', sede);
          return c;
        });
        if (cancelado) return;
        if (e) setError('No se pudo generar el reporte.'); else setSaldos(data || []);
      }
      setCargando(false);
    })();
    return () => { cancelado = true; };
  }, [tipo, desde, hasta, estado, sede]);

  // Lo cobrado incluye la mora, igual que el historial de pagos
  const totalPagos = pagos.reduce((s, p) => s + cobrado(p), 0);
  const totalMora = pagos.reduce((s, p) => s + Number(p.mora || 0), 0);
  const porMetodo = pagos.reduce((a, p) => ({ ...a, [p.metodo]: (a[p.metodo] || 0) + cobrado(p) }), {});
  // Medios antiguos (tarjeta) solo si hay pagos con ellos en el periodo
  const metodosVisibles = [...METODOS_ACTUALES, ...Object.keys(porMetodo).filter((m) => !METODOS_ACTUALES.includes(m))];
  const totalSaldos = saldos.reduce((s, p) => s + Number(p.saldo_pendiente), 0);
  const totalVencido = saldos.reduce((s, p) => s + Number(p.saldo_vencido), 0);

  function exportar() {
    if (tipo === 'pagos') {
      descargarCsv(`pagos_${sede ? `${sede}_` : ''}${desde}_a_${hasta}.csv`,
        ['Código', 'Fecha', 'Cliente', 'Préstamo', 'Cuota', 'Método', 'A la cuota', 'Mora', 'Total cobrado'],
        pagos.map((p) => [p.codigo, fecha(p.fecha_pago), p.prestamos?.clientes?.nombre_mostrar,
          p.prestamos?.codigo, p.cuotas?.numero, METODO[p.metodo] || p.metodo, Number(p.importe).toFixed(2),
          Number(p.mora || 0).toFixed(2), cobrado(p).toFixed(2)]));
    } else {
      descargarCsv(`saldos_pendientes_${sede ? `${sede}_` : ''}${hoy}.csv`,
        ['Préstamo', 'Cliente', 'Estado', 'Próx. vencimiento', 'Total a pagar', 'Saldo pendiente', 'Saldo en mora'],
        saldos.map((s) => [s.codigo, s.cliente, estadoTexto(s.estado_actual), fecha(s.primer_vencimiento_pendiente),
          Number(s.total_a_pagar).toFixed(2), Number(s.saldo_pendiente).toFixed(2), Number(s.saldo_vencido).toFixed(2)]));
    }
  }

  const hayDatos = tipo === 'pagos' ? pagos.length > 0 : saldos.length > 0;

  return (
    <div className="pagina pagina-ancha">
      <div className="cabecera-pagina">
        <div>
          <h1>Reportes</h1>
          <p className="suave">Pagos y saldos pendientes. Puedes exportarlos a CSV para abrirlos en Excel.</p>
        </div>
        <button className="btn btn-sec btn-auto" onClick={exportar} disabled={!hayDatos}>Exportar CSV</button>
      </div>

      <div className="barra-filtros">
        <div className="segmentado" role="group" aria-label="Tipo de reporte">
          <button type="button" className={tipo === 'pagos' ? 'activo' : ''} onClick={() => setTipo('pagos')}>Pagos por periodo</button>
          <button type="button" className={tipo === 'saldos' ? 'activo' : ''} onClick={() => setTipo('saldos')}>Saldos pendientes</button>
        </div>

        {veTodas && <SelectorSede valor={sede} onChange={setSede} />}

        {tipo === 'pagos' ? (
          <div className="filtro-fechas">
            <label>Desde <CampoFecha value={desde} max={hasta} onChange={(e) => setDesde(e.target.value)} /></label>
            <label>Hasta <CampoFecha value={hasta} max={hoy} onChange={(e) => setHasta(e.target.value)} /></label>
          </div>
        ) : (
          <div className="segmentado" role="group" aria-label="Estado">
            {[['todos', 'Todos'], ['vigente', 'Vigentes'], ['vencido', 'Morosos'], ['extrajudicial', 'Judicial']].map(([v, t]) => (
              <button key={v} type="button" className={estado === v ? 'activo' : ''} onClick={() => setEstado(v)}>{t}</button>
            ))}
          </div>
        )}
      </div>

      {error && <div className="alerta alerta-error" role="alert">{error}</div>}

      {tipo === 'pagos' ? (
        <>
          <div className="resumen">
            <div className="resumen-item"><span className="suave chico">Total cobrado</span><strong>{soles(totalPagos)}</strong></div>
            <div className="resumen-item"><span className="suave chico">N.º de pagos</span><strong>{pagos.length}</strong></div>
            {metodosVisibles.map((m) => (
              <div key={m} className="resumen-item">
                <span className="suave chico">{METODO[m] || m}</span><strong>{soles(porMetodo[m] || 0)}</strong>
              </div>
            ))}
          </div>
          {totalMora > 0 && <p className="suave chico">El total cobrado incluye {soles(totalMora)} de mora.</p>}
          <div className="tabla-wrap">
            <table className="tabla">
              <thead><tr><th>Código</th><th>Fecha</th><th>Cliente</th><th>Préstamo</th><th>Cuota</th><th>Método</th><th>Importe</th></tr></thead>
              <tbody>
                {cargando && <tr><td colSpan="7" className="tabla-vacia">Cargando…</td></tr>}
                {!cargando && pagos.length === 0 && <tr><td colSpan="7" className="tabla-vacia">No hay pagos en este periodo.</td></tr>}
                {!cargando && pagos.map((p) => (
                  <tr key={p.codigo}>
                    <td>{p.codigo}</td><td>{fecha(p.fecha_pago)}</td>
                    <td>{p.prestamos?.clientes?.nombre_mostrar}</td><td>{p.prestamos?.codigo}</td>
                    <td>{p.cuotas?.numero}</td><td>{METODO[p.metodo] || p.metodo}</td>
                    <td>
                      {soles(cobrado(p))}
                      {Number(p.mora) > 0 && <div className="suave chico">incluye {soles(p.mora)} de mora</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          <div className="resumen resumen-3">
            <div className="resumen-item"><span className="suave chico">Préstamos con saldo</span><strong>{saldos.length}</strong></div>
            <div className="resumen-item"><span className="suave chico">Saldo pendiente</span><strong>{soles(totalSaldos)}</strong></div>
            <div className="resumen-item"><span className="suave chico">De ese saldo, en mora</span><strong className="txt-error">{soles(totalVencido)}</strong></div>
          </div>
          <div className="tabla-wrap">
            <table className="tabla">
              <thead><tr><th>Préstamo</th><th>Cliente</th><th>Estado</th><th>Próx. vencimiento</th><th>Total</th><th>Saldo pendiente</th><th>En mora</th></tr></thead>
              <tbody>
                {cargando && <tr><td colSpan="7" className="tabla-vacia">Cargando…</td></tr>}
                {!cargando && saldos.length === 0 && <tr><td colSpan="7" className="tabla-vacia">No hay saldos pendientes.</td></tr>}
                {!cargando && saldos.map((s) => (
                  <tr key={s.codigo}>
                    <td>{s.codigo}</td><td>{s.cliente}</td>
                    <td><span className={`badge badge-${s.estado_actual}`}>{estadoTexto(s.estado_actual)}</span></td>
                    <td>{fecha(s.primer_vencimiento_pendiente)}</td>
                    <td>{soles(s.total_a_pagar)}</td><td>{soles(s.saldo_pendiente)}</td>
                    <td className={Number(s.saldo_vencido) > 0 ? 'txt-error' : ''}>{soles(s.saldo_vencido)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}