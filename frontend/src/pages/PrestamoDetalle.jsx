import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useRol } from '../lib/useRol';
import { useSedes, nombreSede } from '../lib/sedes';
import { soles, fecha, fechaHora, hoyLima, pct, METODO, estadoTexto, numComprobante, TIPO_COMPROBANTE } from '../lib/fmt';
import { colorVencimiento, TEXTO_COLOR } from '../lib/semaforo';
import LeyendaColores from '../components/LeyendaColores.jsx';
import { api } from '../lib/api';
import LinkDePago from '../components/LinkDePago.jsx';
import ElegirComprobante from '../components/ElegirComprobante.jsx';
import { useTiempoReal } from '../lib/useTiempoReal';

const VEN_PAGOS = ['administrador', 'gerente', 'asesor'];

function estadoEnlace(e) {
  if (e.estado === 'pagado') return ['badge-vigente', 'Pagado'];
  if (e.estado === 'revisar') return ['badge-vencido', 'Revisar'];
  if (e.estado === 'anulado') return ['badge-cancelado', 'Anulado'];
  if (new Date(e.vence_at) < new Date()) return ['badge-cancelado', 'Vencido'];
  return ['badge-pendiente', 'Esperando pago'];
}

// Adelantos registrados antes de 21_pagos_simples.sql (ya no se pueden hacer; se muestran en el historial)
const MODALIDADES = { total: 'Cancelar todo', reducir_cuota: 'Reducir la cuota', reducir_plazo: 'Reducir el plazo' };

export default function PrestamoDetalle() {
  const { id } = useParams();
  // Recién registrado desde Nuevo préstamo: monto entregado al cliente
  const registrado = useLocation().state?.registrado;
  const rol = useRol();
  const sedes = useSedes();
  const [p, setP] = useState(null);
  const [cuotas, setCuotas] = useState([]);
  const [pagos, setPagos] = useState([]);
  const [adelantos, setAdelantos] = useState([]);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(true);
  const [enlaces, setEnlaces] = useState([]);
  const [verLink, setVerLink] = useState(false);
  const [verificando, setVerificando] = useState(null);
  const [avisoEnlace, setAvisoEnlace] = useState(null);
  const [version, setVersion] = useState(0);          // se sube para volver a leer todo
  const [cli, setCli] = useState(null);                // tipo y RUC del cliente: para emitir su comprobante (40)
  const [redondeos, setRedondeos] = useState([]);      // céntimos del efectivo que pasaron de una cuota a otra (47)
  const recargar = () => setVersion((v) => v + 1);

  const verPagos = VEN_PAGOS.includes(rol);

  // Se actualiza sola cuando entra un pago, adelanto o link pagado de este préstamo
  useTiempoReal([
    { tabla: 'prestamos', filtro: `id=eq.${id}` },
    ...['cuotas', 'pagos', 'adelantos', 'enlaces_pago'].map((tabla) => ({ tabla, filtro: `prestamo_id=eq.${id}` })),
  ], recargar);

  useEffect(() => {
    (async () => {
      if (version === 0) setCargando(true);
      const { data, error: e } = await supabase.from('v_prestamos').select('*').eq('id', id).single();
      if (e) { setError('No se encontró el préstamo.'); setCargando(false); return; }
      setP(data);
      supabase.from('clientes').select('tipo, ruc').eq('id', data.cliente_id).maybeSingle().then(({ data: c }) => setCli(c));
      // v_cuotas trae los días de atraso y la mora (20_mora_y_extrajudicial.sql); si aún no existe, las cuotas solas
      let { data: cs, error: eq } = await supabase.from('v_cuotas').select('*').eq('prestamo_id', id).order('numero');
      if (eq) ({ data: cs } = await supabase.from('cuotas').select('*').eq('prestamo_id', id).order('numero'));
      setCuotas(cs || []);
      // sin 47_efectivo_un_decimal.sql la tabla no existe: no se muestra nada
      supabase.from('redondeos_efectivo').select('*').eq('prestamo_id', id)
        .then(({ data: rs }) => setRedondeos(rs || []));
      setCargando(false);
    })();
  }, [id, version]);

  useEffect(() => {
    if (!verPagos) return;
    const camposPago = 'id, codigo, importe, fecha_pago, metodo, saldo_cuota, saldo_prestamo, created_at, cuotas(numero)';
    (async () => {
      // sin 20_mora_y_extrajudicial.sql no existe la columna mora; sin 08_pago_adelantado.sql, es_adelanto
      // con su comprobante (31_comprobantes.sql); sin él, los pagos solos
      for (const extra of [', es_adelanto, mora, comprobante_pagos(comprobantes(id, tipo, serie, numero))', ', es_adelanto, mora', ', es_adelanto', '']) {
        const { data } = await supabase.from('pagos').select(camposPago + extra)
          .eq('prestamo_id', id).order('created_at', { ascending: false });
        if (data) return setPagos(data);
      }
      setPagos([]);
    })();
    // Si aún no existe la tabla (08_pago_adelantado.sql) simplemente no se muestran
    supabase.from('adelantos')
      .select('id, codigo, fecha, modalidad, importe, aplicado_vencidas, saldo_antes, saldo_despues, cuotas_antes, cuotas_despues, cuota_antes, cuota_despues, ahorro_intereses, pago_id')
      .eq('prestamo_id', id).order('created_at', { ascending: false })
      .then(({ data }) => setAdelantos(data || []));
    // Si aún no existe la tabla (06_pagos_en_linea.sql) simplemente no se muestran
    supabase.from('enlaces_pago')
      .select('*, cuotas(numero), pagos_mercado_pago(mp_payment_id, importe, estado, nota)')
      .eq('prestamo_id', id).order('created_at', { ascending: false })
      .then(({ data }) => setEnlaces(data || []));
  }, [id, verPagos, version]);

  async function verificar(e) {
    setVerificando(e.id);
    setAvisoEnlace(null);
    try {
      const r = await api(`/pagos-en-linea/enlaces/${e.id}/verificar`, { method: 'POST' });
      setAvisoEnlace(r.nuevos > 0
        ? ['ok', `Se registró ${r.nuevos === 1 ? 'un pago nuevo' : `${r.nuevos} pagos nuevos`}.`]
        : ['aviso', r.pagos_encontrados > 0 ? 'Los pagos de este link ya estaban registrados.' : 'Mercado Pago aún no tiene pagos aprobados para este link.']);
      recargar();
    } catch (err) {
      setAvisoEnlace(['error', err.message]);
    } finally {
      setVerificando(null);
    }
  }

  if (cargando) return <div className="estado-pantalla">Cargando…</div>;
  if (error) {
    return (
      <div className="pagina">
        <div className="alerta alerta-error" role="alert">{error}</div>
        <Link className="btn btn-sec btn-auto" to="/prestamos">Volver a préstamos</Link>
      </div>
    );
  }

  const hoy = hoyLima();
  const pagado = Number(p.total_a_pagar) - Number(p.saldo_pendiente);
  // cuotas que recibieron un adelanto (su monto incluye lo adelantado)
  const conAdelanto = new Set(pagos.filter((g) => g.es_adelanto).map((g) => g.cuotas?.numero));
  const ahorroTotal = adelantos.reduce((s, a) => s + Number(a.ahorro_intereses), 0);
  const extrajudicial = p.estado_actual === 'extrajudicial';
  const puedeCobrar = ['administrador', 'asesor'].includes(rol) && p.estado_actual !== 'cancelado' && !extrajudicial;
  const mora = Number(p.mora_pendiente || 0);
  const conMora = cuotas.some((q) => q.mora !== undefined);   // la base ya calcula mora

  return (
    <div className="pagina pagina-ancha">
      <p className="migas"><Link to="/prestamos">← Préstamos</Link></p>

      {registrado && (
        <div className="alerta alerta-ok" role="status">
          Préstamo registrado como <strong>Vigente</strong>: se entregaron <strong>{soles(registrado)}</strong> al cliente.
          Imprime el contrato firmado para el cliente si aún no lo tiene.
        </div>
      )}

      <div className="cabecera-pagina">
        <div>
          <h1>{p.codigo} <span className={`badge badge-${p.estado_actual}`}>{estadoTexto(p.estado_actual)}</span></h1>
          <p className="suave">
            <Link className="enlace-cliente" to={`/clientes/${p.cliente_id}`}>{p.cliente}</Link>
            {' · '}Otorgado el {fecha(p.fecha_otorgamiento)} · {p.plazo_meses} cuotas cada 30 días
            {p.sede && <> · Sede {nombreSede(sedes, p.sede)}</>}
          </p>
        </div>
        <div className="acciones" style={{ marginTop: 0 }}>
          <Link className="btn btn-sec btn-auto" to={`/prestamos/${p.id}/contrato`}>Ver contrato</Link>
          <a className="btn btn-sec btn-auto" href={`/prestamos/${p.id}/contrato?pdf=1`} target="_blank" rel="noreferrer"
            title="En la ventana de impresión elige «Guardar como PDF»">Descargar PDF</a>
          {puedeCobrar && (
            <button type="button" className="btn btn-sec btn-auto" onClick={() => setVerLink(!verLink)}>
              Link de pago
            </button>
          )}
          {puedeCobrar && (
            <Link className="btn btn-auto" to="/pagos" state={{ prestamoId: p.id }}>Registrar pago</Link>
          )}
        </div>
      </div>

      {verLink && puedeCobrar && (
        <LinkDePago prestamoId={p.id} clienteId={p.cliente_id} telefono={p.telefono}
          onCerrar={() => setVerLink(false)} onEnviado={recargar} />
      )}

      {extrajudicial && (
        <div className="alerta alerta-error" role="status">
          <strong>Cobranza judicial.</strong> Pasaron 360 días sin pagos
          {p.ultimo_pago ? <> (último pago: {fecha(p.ultimo_pago)})</> : <> (nunca pagó)</>}, desde el {fecha(p.fecha_extrajudicial)}.
          Este préstamo ya no puede recibir pagos en Nexo.
        </div>
      )}
      {p.estado_actual === 'vencido' && p.fecha_extrajudicial && (
        <div className="alerta alerta-aviso" role="status">
          Si no registra ningún pago, pasará a cobranza judicial el <strong>{fecha(p.fecha_extrajudicial)}</strong> y
          ya no se podrá pagar.
        </div>
      )}

      <div className="resumen">
        <div className="resumen-item"><span className="suave chico">Capital</span><strong>{soles(p.monto_capital)}</strong></div>
        <div className="resumen-item"><span className="suave chico">Interés ({pct(p.tasa_interes_pct)} mensual)</span><strong>{soles(p.monto_interes)}</strong></div>
        <div className="resumen-item"><span className="suave chico">Pagado</span><strong>{soles(pagado)}</strong></div>
        <div className="resumen-item"><span className="suave chico">Saldo pendiente</span><strong>{soles(p.saldo_pendiente)}</strong></div>
        {mora > 0 && (
          <div className="resumen-item">
            <span className="suave chico">Mora a hoy (1 % diario compuesto)</span>
            <strong className="txt-error">{soles(mora)}</strong>
          </div>
        )}
      </div>

      <section className="seccion">
        <h2>Cronograma de cuotas</h2>
        <LeyendaColores />
        <div className="tabla-wrap">
          <table className="tabla">
            <thead>
              <tr><th>Cuota</th><th>Vence</th><th>Monto</th><th>Capital</th><th>Interés</th><th>Pagado</th><th>Saldo</th>
                {conMora && <th>Mora</th>}<th>Estado</th></tr>
            </thead>
            <tbody>
              {cuotas.map((q) => {
                const saldo = Number(q.saldo);
                const vencida = saldo > 0 && q.fecha_vencimiento < hoy;
                const color = colorVencimiento(q.fecha_vencimiento, saldo > 0, hoy);
                return (
                  <tr key={q.id} className={`fila-${color}${saldo > 0 ? '' : ' fila-pagada'}`}>
                    <td>{q.numero}</td>
                    <td>{fecha(q.fecha_vencimiento)}</td>
                    <td>
                      {soles(q.monto)}
                      {conAdelanto.has(q.numero) && <div className="suave chico">incluye adelanto</div>}
                      {redondeos.filter((r) => r.cuota_destino === q.id).map((r) => (
                        <div key={`d-${r.id}`} className="suave chico">
                          {r.tipo === 'descuento'
                            ? <>descuento de {soles(r.monto)} (sobró en la cuota {cuotas.find((c) => c.id === r.cuota_origen)?.numero})</>
                            : <>incluye {soles(r.monto)} de la cuota {cuotas.find((c) => c.id === r.cuota_origen)?.numero}</>}
                        </div>
                      ))}
                      {redondeos.filter((r) => r.cuota_origen === q.id).map((r) => (
                        <div key={`o-${r.id}`} className="suave chico">
                          {r.tipo === 'descuento'
                            ? <>sobraron {soles(r.monto)}: descuento en la cuota {cuotas.find((c) => c.id === r.cuota_destino)?.numero}</>
                            : r.cuota_destino
                            ? <>{soles(r.monto)} pasaron a la cuota {cuotas.find((c) => c.id === r.cuota_destino)?.numero}</>
                            : <>{soles(r.monto)} asumidos por la empresa</>}
                        </div>
                      ))}
                    </td>
                    <td>{q.capital != null ? soles(q.capital) : '—'}</td>
                    <td>{q.interes != null ? soles(q.interes) : '—'}</td>
                    <td>{soles(q.monto_pagado)}</td>
                    <td>{soles(q.saldo)}</td>
                    {conMora && (
                      <td>
                        {Number(q.mora) > 0
                          ? <><strong className="txt-error">{soles(q.mora)}</strong><div className="suave chico">
                            {/* días con mora pendiente (36); sin ese archivo, los de atraso */}
                            {q.dias_mora != null ? `${q.dias_mora} día(s) con mora` : `${q.dias_atraso} día(s) de atraso`}
                          </div></>
                          : Number(q.mora_cobrada) > 0
                            ? <span className="suave chico">Pagó {soles(q.mora_cobrada)}</span>
                            : '—'}
                      </td>
                    )}
                    <td>
                      {saldo === 0 ? <strong>✓ Pagada</strong>
                        : vencida ? <strong>Vencida</strong>
                        : color !== 'negro' ? <span className={`etiqueta-color etiqueta-${color}`}>{TEXTO_COLOR[color]}</span>
                        : Number(q.monto_pagado) > 0 ? 'Pago parcial' : 'Pendiente'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {adelantos.length > 0 && (
        <section className="seccion">
          <div className="seccion-cab">
            <h2>Pagos adelantados</h2>
            <span className="txt-ok">Ahorro total en intereses: {soles(ahorroTotal)}</span>
          </div>
          <div className="tabla-wrap">
            <table className="tabla">
              <thead>
                <tr><th>Código</th><th>Fecha</th><th>Tipo</th><th>Importe</th><th>Saldo</th>
                  <th>Cuotas pendientes</th><th>Cuota</th><th>Ahorro</th><th></th></tr>
              </thead>
              <tbody>
                {adelantos.map((a) => (
                  <tr key={a.id}>
                    <td>{a.codigo}</td>
                    <td>{fecha(a.fecha)}</td>
                    <td>{MODALIDADES[a.modalidad]}</td>
                    <td>
                      {soles(a.importe)}
                      {Number(a.aplicado_vencidas) > 0 && (
                        <div className="suave chico">{soles(a.aplicado_vencidas)} a cuotas vencidas</div>
                      )}
                    </td>
                    <td>{soles(a.saldo_antes)} → {soles(a.saldo_despues)}</td>
                    <td>{a.cuotas_antes} → {a.cuotas_despues}</td>
                    <td>{a.cuota_despues != null ? `${soles(a.cuota_antes)} → ${soles(a.cuota_despues)}` : '—'}</td>
                    <td className="txt-ok">{soles(a.ahorro_intereses)}</td>
                    <td />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {verPagos && enlaces.length > 0 && (
        <section className="seccion">
          <h2>Links de pago</h2>
          {avisoEnlace && <div className={`alerta alerta-${avisoEnlace[0]}`} role="status">{avisoEnlace[1]}</div>}
          <div className="tabla-wrap">
            <table className="tabla">
              <thead><tr><th>Generado</th><th>Cuota</th><th>Importe</th><th>Vence</th><th>Estado</th><th></th></tr></thead>
              <tbody>
                {enlaces.map((e) => {
                  const [clase, texto] = estadoEnlace(e);
                  const revisar = (e.pagos_mercado_pago || []).filter((m) => m.estado === 'revisar');
                  return (
                    <tr key={e.id}>
                      <td>{fechaHora(e.created_at)}</td>
                      <td>{e.cuotas?.numero}</td>
                      <td>
                        {soles(e.importe)}
                        {Number(e.mora) > 0 && <div className="suave chico">incluye {soles(e.mora)} de mora</div>}
                      </td>
                      <td>{fechaHora(e.vence_at)}</td>
                      <td>
                        <span className={`badge ${clase}`}>{texto}</span>
                        {e.estado === 'anulado' && e.nota && <div className="suave chico">{e.nota}</div>}
                        {revisar.map((m) => (
                          <div key={m.mp_payment_id} className="txt-error chico">
                            Pago Mercado Pago n.° {m.mp_payment_id}: {m.nota}
                          </div>
                        ))}
                      </td>
                      <td className="celda-acciones">
                        {e.estado !== 'pagado' && (
                          <button type="button" className="btn btn-sec btn-auto btn-chico"
                            disabled={verificando === e.id} onClick={() => verificar(e)}>
                            {verificando === e.id ? 'Consultando…' : 'Consultar pago'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="suave chico">
            El pago se registra solo cuando Mercado Pago avisa. Si el cliente dice que ya pagó y no aparece,
            usa «Consultar pago».
          </p>
        </section>
      )}

      {verPagos && (
        <section className="seccion">
          <h2>Historial de pagos</h2>
          <div className="tabla-wrap">
            <table className="tabla">
              <thead>
                <tr><th>Código</th><th>Registrado</th><th>Fecha de pago</th><th>Cuota</th><th>Método</th>
                  <th>Importe</th><th>Saldo cuota</th><th>Saldo préstamo</th><th>Comprobante</th></tr>
              </thead>
              <tbody>
                {pagos.length === 0 && <tr><td colSpan="9" className="tabla-vacia">Aún no hay pagos registrados.</td></tr>}
                {pagos.map((g) => (
                  <tr key={g.id}>
                    <td>{g.codigo}</td>
                    <td>{fechaHora(g.created_at)}</td>
                    <td>{fecha(g.fecha_pago)}</td>
                    <td>{g.cuotas?.numero}</td>
                    <td>{METODO[g.metodo]}</td>
                    <td>
                      {soles(Number(g.importe) + Number(g.mora || 0))}
                      {g.es_adelanto && <span className="badge badge-pendiente" style={{ marginLeft: 6 }}>Adelanto</span>}
                      {Number(g.mora) > 0 && <div className="suave chico">Cuota {soles(g.importe)} + mora {soles(g.mora)}</div>}
                    </td>
                    <td>{soles(g.saldo_cuota)}</td>
                    <td>{soles(g.saldo_prestamo)}</td>
                    <td>
                      {(() => {
                        const cp = Array.isArray(g.comprobante_pagos) ? g.comprobante_pagos[0] : g.comprobante_pagos;
                        const c = cp?.comprobantes;
                        return c
                          ? <Link className="enlace-cliente" to={`/comprobantes/${c.id}`}>{TIPO_COMPROBANTE[c.tipo]} {numComprobante(c)}</Link>
                          : ['administrador', 'asesor'].includes(rol)
                            ? <ElegirComprobante pagoId={g.id} compacto esEmpresa={cli?.tipo === 'juridica'}
                                rucConocido={cli?.ruc ?? ''} onEmitido={() => setVersion((v) => v + 1)} />
                            : <span className="suave chico">Sin comprobante</span>;
                      })()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}