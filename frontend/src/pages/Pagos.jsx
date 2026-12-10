import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { api } from '../lib/api';
import { soles, fecha, hoyLima, METODO, METODOS_CAJA } from '../lib/fmt';
import PagoAdelantado from '../components/PagoAdelantado.jsx';
import { useTiempoReal } from '../lib/useTiempoReal';
import { useConfirmar } from '../components/Confirmar.jsx';

// Cierra en Mercado Pago los links que quedaron anulados al pagar (no bloquea la pantalla)
const cerrarLinksAnulados = (prestamoId) =>
  api('/pagos-en-linea/enlaces/cerrar-anulados', { method: 'POST', body: { prestamo_id: prestamoId } }).catch(() => {});

export default function Pagos() {
  const location = useLocation();
  const prestamoInicial = location.state?.prestamoId;

  const [q, setQ] = useState('');
  const [resultados, setResultados] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const [prestamo, setPrestamo] = useState(null);
  const [confirmar, dialogo] = useConfirmar();
  const [cuotas, setCuotas] = useState([]);

  const [fechaPago, setFechaPago] = useState(hoyLima());
  // Hasta 2 medios por cuota: [{ metodo, importe, referencia }]
  const [partes, setPartes] = useState([{ metodo: 'efectivo', importe: '', referencia: '' }]);
  const [pagosPrevios, setPagosPrevios] = useState(0);   // pagos que ya tiene la cuota pendiente
  const cuotaDelFormulario = useRef(null);   // el formulario se reinicia solo si cambia la cuota a pagar
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [hecho, setHecho] = useState(null);
  const [recientes, setRecientes] = useState([]);
  const [tipo, setTipo] = useState(location.state?.tipo === 'adelanto' ? 'adelanto' : 'cuota');            // 'cuota' | 'adelanto'
  const [adelanto, setAdelanto] = useState(null);       // último adelanto registrado

  const cargarRecientes = useCallback(async () => {
    const { data } = await supabase
      .from('pagos')
      .select('id, codigo, importe, fecha_pago, metodo, es_adelanto, prestamos(codigo, clientes(nombre_mostrar)), cuotas(numero)')
      .order('created_at', { ascending: false })
      .limit(15);
    if (data) return setRecientes(data);
    // sin 08_pago_adelantado.sql aún no existe la columna es_adelanto
    const { data: d2 } = await supabase
      .from('pagos')
      .select('id, codigo, importe, fecha_pago, metodo, prestamos(codigo, clientes(nombre_mostrar)), cuotas(numero)')
      .order('created_at', { ascending: false })
      .limit(15);
    setRecientes(d2 || []);
  }, []);

  const cargarPrestamo = useCallback(async (id) => {
    const { data: p } = await supabase
      .from('v_prestamos')
      .select('id, codigo, cliente, cliente_id, saldo_pendiente, total_a_pagar, estado_actual, fecha_otorgamiento')
      .eq('id', id).single();
    const [{ data: cs }, { data: ult }] = await Promise.all([
      supabase.from('cuotas').select('*').eq('prestamo_id', id).order('numero'),
      supabase.from('pagos').select('fecha_pago').eq('prestamo_id', id)
        .order('fecha_pago', { ascending: false }).limit(1).maybeSingle(),
    ]);
    // el pago no puede tener fecha anterior al préstamo ni al último pago
    if (p) p.fecha_minima = [p.fecha_otorgamiento, ult?.fecha_pago].filter(Boolean).sort().pop();
    const pend = (cs || []).find((c) => Number(c.saldo) > 0);
    let previos = 0;
    if (pend) {
      const { count } = await supabase.from('pagos').select('id', { count: 'exact', head: true })
        .eq('cuota_id', pend.id).eq('es_adelanto', false);
      previos = count || 0;
    }
    setPrestamo(p);
    setCuotas(cs || []);
    setPagosPrevios(previos);
    // Si llega un cambio en tiempo real de otra caja, no se borra lo que se está escribiendo
    const clave = pend ? `${pend.id}:${pend.saldo}` : null;
    if (cuotaDelFormulario.current !== clave) {
      cuotaDelFormulario.current = clave;
      setPartes([{ metodo: 'efectivo', importe: pend ? Number(pend.saldo).toFixed(2) : '', referencia: '' }]);
    }
  }, []);

  useEffect(() => { cargarRecientes(); }, [cargarRecientes]);
  // Pagos hechos en otra caja o por Mercado Pago aparecen sin recargar
  useTiempoReal(['pagos', 'cuotas'], () => {
    cargarRecientes();
    if (prestamo?.id) cargarPrestamo(prestamo.id);
  });
  useEffect(() => { if (prestamoInicial) cargarPrestamo(prestamoInicial); }, [prestamoInicial, cargarPrestamo]);

  useEffect(() => {
    const texto = q.replace(/[%*,()]/g, ' ').trim();
    if (texto.length < 2) { setResultados([]); return; }
    let cancelado = false;
    const t = setTimeout(async () => {
      setBuscando(true);
      const { data } = await supabase
        .from('v_prestamos')
        .select('id, codigo, cliente, saldo_pendiente, estado_actual')
        .neq('estado_actual', 'cancelado')
        .or(`codigo.ilike.*${texto}*,cliente.ilike.*${texto}*`)
        .order('codigo').limit(8);
      if (!cancelado) { setResultados(data || []); setBuscando(false); }
    }, 300);
    return () => { cancelado = true; clearTimeout(t); };
  }, [q]);

  const hoy = hoyLima();
  const pendiente = cuotas.find((c) => Number(c.saldo) > 0);
  const saldoCuota = pendiente ? Number(pendiente.saldo) : 0;
  const vencida = pendiente && pendiente.fecha_vencimiento < hoy;
  const segundoPago = pagosPrevios >= 1;               // el segundo pago debe completar la cuota
  const montos = partes.map((x) => Math.round(Number(x.importe) * 100) / 100);
  const suma = Math.round(montos.reduce((a, b) => a + (b || 0), 0) * 100) / 100;
  const quedara = Math.round((saldoCuota - suma) * 100) / 100;

  function cambiarParte(i, campo, valor) {
    setPartes((ps) => {
      const nuevas = ps.map((x, k) => (k === i ? { ...x, [campo]: valor } : x));
      // con dos medios, el segundo completa lo que falta del primero
      if (campo === 'importe' && i === 0 && nuevas.length === 2) {
        const resto = Math.round((saldoCuota - Number(valor || 0)) * 100) / 100;
        nuevas[1] = { ...nuevas[1], importe: resto > 0 ? resto.toFixed(2) : '' };
      }
      return nuevas;
    });
  }
  function agregarMedio() {
    // si el primero cubría todo, se reparte a la mitad para empezar
    let primero = montos[0] || 0;
    if (primero >= saldoCuota) primero = Math.round(saldoCuota * 50) / 100;
    const resto = Math.round((saldoCuota - primero) * 100) / 100;
    setPartes((ps) => [{ ...ps[0], importe: primero.toFixed(2) }, { metodo: 'transferencia', importe: resto.toFixed(2), referencia: '' }]);
  }

  function elegir(p) {
    setQ(''); setResultados([]); setHecho(null); setAdelanto(null); setError(''); setTipo('cuota');
    cargarPrestamo(p.id);
  }

  async function guardar(e) {
    e.preventDefault();
    if (tipo === 'adelanto') return;   // el adelanto tiene sus propios botones
    setError('');
    if (!pendiente) return setError('Este préstamo no tiene cuotas pendientes.');
    if (!fechaPago || fechaPago > hoy) return setError('La fecha de pago no puede ser futura.');
    for (const [i, x] of partes.entries()) {
      const etiqueta = partes.length > 1 ? ` (medio ${i + 1})` : '';
      if (!(montos[i] > 0)) return setError(`Ingresa un importe mayor que cero${etiqueta}.`);
      if (x.metodo === 'transferencia' && x.referencia.trim().length < 3) {
        return setError(`Indica el número de operación de la transferencia${etiqueta}.`);
      }
    }
    if (suma > saldoCuota) return setError(`El importe supera el saldo de la cuota (${soles(saldoCuota)}).`);
    if ((segundoPago || partes.length === 2) && suma !== saldoCuota) {
      return setError(segundoPago
        ? `Es el segundo pago de esta cuota: debe completarla con ${soles(saldoCuota)}.`
        : `Entre los dos medios deben completar la cuota (${soles(saldoCuota)}).`);
    }

    const seguro = await confirmar({
      titulo: '¿Registrar este pago?',
      mensaje: quedara > 0
        ? `Es un pago parcial: la cuota quedará con ${soles(quedara)} y el siguiente pago deberá completarla (máximo 2 pagos por cuota). Un pago registrado no se puede editar ni borrar.`
        : 'Un pago registrado no se puede editar ni borrar. Revisa que el dinero ya esté en caja.',
      detalle: [
        ['Préstamo', `${prestamo.codigo} · ${prestamo.cliente}`],
        ['Cuota', `N.° ${pendiente.numero}`],
        ...partes.map((x, i) => [
          partes.length > 1 ? `Medio ${i + 1}` : 'Medio de pago',
          `${METODO[x.metodo]} · ${soles(montos[i])}${x.referencia.trim() ? ` · Op. ${x.referencia.trim()}` : ''}`,
        ]),
        ['Fecha', fecha(fechaPago)],
      ],
      accion: `Registrar ${soles(suma)}`,
    });
    if (!seguro) return;

    setGuardando(true);
    const { data, error: eRpc } = partes.length === 1
      ? await supabase.rpc('registrar_pago', {
        p_cuota_id: pendiente.id, p_importe: montos[0], p_fecha: fechaPago,
        p_metodo: partes[0].metodo, p_referencia: partes[0].referencia.trim() || null,
      })
      : await supabase.rpc('registrar_pago_dividido', {
        p_cuota_id: pendiente.id, p_fecha: fechaPago,
        p_pagos: partes.map((x, i) => ({ metodo: x.metodo, importe: montos[i], referencia: x.referencia.trim() || null })),
      });
    setGuardando(false);
    if (eRpc) {
      return setError(eRpc.code === '42501' ? 'Tu rol no tiene permiso para registrar pagos.' : eRpc.message);
    }

    const ids = Array.isArray(data) ? data : [data];
    const { data: gs } = await supabase
      .from('pagos').select('id, codigo, importe, saldo_prestamo, saldo_cuota').in('id', ids).order('codigo');
    setHecho({ pagos: gs || [], importe: suma, saldoPrestamo: gs?.[gs.length - 1]?.saldo_prestamo, saldoCuota: quedara });

    await cargarPrestamo(prestamo.id);
    cargarRecientes();
    cerrarLinksAnulados(prestamo.id);
  }

  const cancelado = prestamo && prestamo.estado_actual === 'cancelado';

  return (
    <div className="pagina pagina-ancha">
      {dialogo}
      <div className="cabecera-pagina">
        <div>
          <h1>Pagos</h1>
          <p className="suave">
            Se paga siempre la cuota más antigua pendiente. El cliente también puede adelantar pagos o cancelar todo.
            Los pagos no se pueden editar ni borrar.
          </p>
        </div>
      </div>

      {hecho && (
        <div className="alerta alerta-ok">
          {hecho.pagos.length > 1 ? 'Pagos' : 'Pago'} de {soles(hecho.importe)} registrado.
          {hecho.saldoCuota > 0 && <> La cuota queda con {soles(hecho.saldoCuota)}.</>}
          {' '}Saldo del préstamo: {soles(hecho.saldoPrestamo)}.{' '}
          {hecho.pagos.map((g) => (
            <span key={g.id}>
              {' '}<Link className="enlace-cliente" to={`/pagos/${g.id}/constancia`}><strong>Constancia {g.codigo}</strong></Link>
            </span>
          ))}
        </div>
      )}

      {adelanto && (
        <div className="alerta alerta-ok">
          Adelanto <strong>{adelanto.codigo}</strong> de {soles(adelanto.importe)} registrado.
          {Number(adelanto.saldo_despues) > 0
            ? <> Nuevo saldo: {soles(adelanto.saldo_despues)}.</>
            : <> El préstamo quedó cancelado.</>}
          {' '}Ahorro en intereses: {soles(adelanto.ahorro_intereses)}.{' '}
          {adelanto.pago_id && (
            <Link className="enlace-cliente" to={`/pagos/${adelanto.pago_id}/constancia`}><strong>Ver constancia</strong></Link>
          )}
        </div>
      )}

      <form onSubmit={guardar} noValidate className="tarjeta">
        <section>
          <h2>1. Préstamo</h2>
          {!prestamo ? (
            <div className="campo">
              <label htmlFor="buscar_pre">Buscar por código o cliente</label>
              <input id="buscar_pre" value={q} autoComplete="off" placeholder="Ej. PR-000001 o nombre"
                onChange={(e) => setQ(e.target.value)} />
              {buscando && <p className="ayuda">Buscando…</p>}
              {!buscando && q.trim().length >= 2 && resultados.length === 0 && (
                <p className="ayuda ayuda-aviso">No hay préstamos pendientes que coincidan.</p>
              )}
              {resultados.length > 0 && (
                <ul className="lista-resultados">
                  {resultados.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => elegir(p)}>
                        <span><strong>{p.codigo}</strong> · {p.cliente}</span>
                        <span className="chico">
                          <span className={`badge badge-${p.estado_actual}`}>{p.estado_actual}</span>{' '}
                          Saldo {soles(p.saldo_pendiente)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="cliente-elegido">
              <div>
                <strong>{prestamo.codigo}</strong> · {prestamo.cliente}
                <div className="suave chico">
                  <span className={`badge badge-${prestamo.estado_actual}`}>{prestamo.estado_actual}</span>{' '}
                  <Link className="enlace-cliente" to={`/prestamos/${prestamo.id}`}>Ver historial</Link>
                </div>
              </div>
              <div className="cupo">
                <span className="suave chico">Saldo del préstamo</span>
                <strong>{soles(prestamo.saldo_pendiente)}</strong>
              </div>
              <button type="button" className="btn btn-sec btn-auto btn-chico"
                onClick={() => { setPrestamo(null); setCuotas([]); setHecho(null); setAdelanto(null); setTipo('cuota'); }}>Cambiar</button>
            </div>
          )}
        </section>

        {prestamo && cancelado && (
          <div className="alerta alerta-ok">Este préstamo está cancelado: no tiene saldo pendiente.</div>
        )}

        {prestamo && pendiente && (
          <div className="segmentado" role="group" aria-label="Tipo de pago" style={{ marginTop: '1.25rem' }}>
            <button type="button" className={tipo === 'cuota' ? 'activo' : ''} aria-pressed={tipo === 'cuota'}
              onClick={() => { setTipo('cuota'); setAdelanto(null); }}>Pagar cuota</button>
            <button type="button" className={tipo === 'adelanto' ? 'activo' : ''} aria-pressed={tipo === 'adelanto'}
              onClick={() => { setTipo('adelanto'); setHecho(null); }}>Pago adelantado</button>
          </div>
        )}

        {prestamo && pendiente && tipo === 'adelanto' && (
          <PagoAdelantado
            key={prestamo.id}
            prestamoId={prestamo.id}
            onRegistrado={async (ad) => {
              setAdelanto(ad);
              await cargarPrestamo(prestamo.id);
              cargarRecientes();
              cerrarLinksAnulados(prestamo.id);
            }}
          />
        )}

        {prestamo && pendiente && tipo === 'cuota' && (
          <>
            <section className="bloque">
              <h2>2. Cuota a pagar</h2>
              <div className="resumen resumen-3">
                <div className="resumen-item">
                  <span className="suave chico">Cuota</span>
                  <strong>N.º {pendiente.numero} de {cuotas.length}</strong>
                </div>
                <div className="resumen-item">
                  <span className="suave chico">Vence</span>
                  <strong className={vencida ? 'txt-error' : ''}>
                    {fecha(pendiente.fecha_vencimiento)}{vencida && ' (vencida)'}
                  </strong>
                </div>
                <div className="resumen-item">
                  <span className="suave chico">Saldo de la cuota</span>
                  <strong>{soles(saldoCuota)}</strong>
                </div>
              </div>
            </section>

            <section className="bloque">
              <h2>3. Pago</h2>
              <div className="campo" style={{ maxWidth: 260 }}>
                <label htmlFor="fechaPago">Fecha de pago</label>
                <input id="fechaPago" type="date" min={prestamo?.fecha_minima} max={hoy} value={fechaPago}
                  onChange={(e) => setFechaPago(e.target.value)} />
              </div>

              {segundoPago && (
                <div className="alerta alerta-aviso">
                  Esta cuota ya tiene un pago parcial. Este es el segundo y último: debe completarla con {soles(saldoCuota)}.
                </div>
              )}

              {partes.map((x, i) => (
                <div className="medio-pago" key={i}>
                  {partes.length > 1 && <div className="medio-pago-titulo">Medio {i + 1}</div>}
                  <div className="grid-3">
                    <div className="campo">
                      <label htmlFor={`metodo${i}`}>Medio de pago</label>
                      <select id={`metodo${i}`} value={x.metodo} onChange={(e) => cambiarParte(i, 'metodo', e.target.value)}>
                        {Object.entries(METODOS_CAJA).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                      </select>
                    </div>
                    <div className="campo">
                      <label htmlFor={`importe${i}`}>Importe (S/)</label>
                      <input id={`importe${i}`} inputMode="decimal" value={x.importe}
                        readOnly={segundoPago} onChange={(e) => cambiarParte(i, 'importe', e.target.value.replace(',', '.'))} />
                    </div>
                    {x.metodo === 'transferencia' && (
                      <div className="campo">
                        <label htmlFor={`ref${i}`}>N.º de operación</label>
                        <input id={`ref${i}`} maxLength={40} value={x.referencia} placeholder="Ej. 00123456"
                          onChange={(e) => cambiarParte(i, 'referencia', e.target.value)} />
                      </div>
                    )}
                  </div>
                  {i === 1 && (
                    <button type="button" className="btn-enlace" onClick={() => setPartes((ps) => ps.slice(0, 1))}>
                      Quitar este medio
                    </button>
                  )}
                </div>
              ))}

              {!segundoPago && partes.length === 1 && (
                <button type="button" className="btn-enlace" onClick={agregarMedio}>+ Pagar con otro medio también</button>
              )}
              <p className="ayuda">
                {quedara > 0 && suma > 0
                  ? <>Pago parcial: la cuota quedará con <strong>{soles(quedara)}</strong>. El siguiente pago deberá completarla (máximo 2 pagos por cuota).</>
                  : partes.length === 2 ? <>Total: <strong>{soles(suma)}</strong> de {soles(saldoCuota)}.</>
                  : 'Se puede pagar con hasta 2 pagos por cuota, con el mismo medio o con medios distintos.'}
                {' '}Para <strong>Yape</strong>, genera el <Link className="enlace-cliente" to={`/prestamos/${prestamo.id}`}>link de pago</Link> (Mercado Pago) desde el préstamo.
              </p>
            </section>

            {error && <div className="alerta alerta-error" role="alert">{error}</div>}
            <div className="acciones">
              <button className="btn btn-auto" disabled={guardando || !(saldoCuota > 0)}>
                {guardando ? 'Registrando…' : 'Registrar pago'}
              </button>
            </div>
          </>
        )}
      </form>

      <section className="seccion" style={{ marginTop: '1.75rem' }}>
        <h2>Últimos pagos registrados</h2>
        <div className="tabla-wrap">
          <table className="tabla">
            <thead>
              <tr><th>Código</th><th>Fecha</th><th>Cliente</th><th>Préstamo</th><th>Cuota</th><th>Método</th><th>Importe</th><th></th></tr>
            </thead>
            <tbody>
              {recientes.length === 0 && <tr><td colSpan="8" className="tabla-vacia">Aún no hay pagos.</td></tr>}
              {recientes.map((g) => (
                <tr key={g.id}>
                  <td>{g.codigo}</td>
                  <td>{fecha(g.fecha_pago)}</td>
                  <td>{g.prestamos?.clientes?.nombre_mostrar}</td>
                  <td>{g.prestamos?.codigo}</td>
                  <td>{g.cuotas?.numero}</td>
                  <td>{METODO[g.metodo]}</td>
                  <td>{soles(g.importe)}{g.es_adelanto && <span className="badge badge-pendiente" style={{ marginLeft: 6 }}>Adelanto</span>}</td>
                  <td><Link className="enlace-cliente" to={`/pagos/${g.id}/constancia`}>Constancia</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}