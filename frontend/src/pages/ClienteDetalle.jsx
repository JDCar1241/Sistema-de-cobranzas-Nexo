import { useEffect, useState, useCallback } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useRol } from '../lib/useRol';
import { soles, fecha, hoyLima, METODO, cobrado, telefonoValido, estadoTexto } from '../lib/fmt';
import { rucDeDni } from '../lib/ruc';
import { verificarRuc10 } from '../lib/api';
import { colorVencimiento, TEXTO_COLOR } from '../lib/semaforo';
import LeyendaColores from '../components/LeyendaColores.jsx';
import { useSedes, nombreSede } from '../lib/sedes';
import { useTiempoReal } from '../lib/useTiempoReal';

const EDITAN = ['administrador', 'asesor'];
const VEN_PAGOS = ['administrador', 'gerente', 'asesor'];

export default function ClienteDetalle() {
  const { id } = useParams();
  const rol = useRol();
  const sedes = useSedes();

  const [cliente, setCliente] = useState(null);
  // Desde el detalle de un préstamo: abre la edición y ofrece volver (state { editar, volverA })
  const location = useLocation();
  const volverA = location.state?.volverA || null;
  const [editarAlCargar, setEditarAlCargar] = useState(!!location.state?.editar);
  const [guardado, setGuardado] = useState(false);
  const [prestamos, setPrestamos] = useState([]);
  const [cuotas, setCuotas] = useState({});
  const [pagos, setPagos] = useState([]);
  const [tope, setTope] = useState(10000);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [editando, setEditando] = useState(false);
  const [contacto, setContacto] = useState({ telefono: '', correo: '', direccion: '', tiene_ruc: false });
  const [guardando, setGuardando] = useState(false);
  const [errorEdicion, setErrorEdicion] = useState('');

  const cargar = useCallback(async (silencioso = false) => {
    if (!silencioso) setCargando(true);
    setError('');
    try {
      const { data: c, error: eC } = await supabase
        .from('clientes')
        .select('*, representantes(dni, nombres, apellidos)')
        .eq('id', id)
        .single();
      if (eC) throw eC;
      setCliente(c);

      const { data: cfg } = await supabase
        .from('configuracion').select('valor').eq('clave', 'tope_capital_cliente').single();
      if (cfg) setTope(Number(cfg.valor));

      const { data: ps, error: eP } = await supabase
        .from('v_prestamos')
        .select('*')
        .eq('cliente_id', id)
        .order('fecha_otorgamiento', { ascending: false });
      if (eP) throw eP;
      setPrestamos(ps);

      const ids = ps.map((p) => p.id);
      if (ids.length) {
        const { data: cs } = await supabase
          .from('cuotas').select('*').in('prestamo_id', ids).order('numero');
        const porPrestamo = {};
        (cs || []).forEach((q) => { (porPrestamo[q.prestamo_id] ||= []).push(q); });
        setCuotas(porPrestamo);

        const { data: pg } = await supabase
          .from('pagos')
          .select('id, codigo, importe, mora, fecha_pago, metodo, saldo_prestamo, prestamos(codigo), cuotas(numero)')
          .in('prestamo_id', ids)
          .order('created_at', { ascending: false });
        setPagos(pg || []);
      } else {
        setCuotas({});
        setPagos([]);
      }
    } catch (e) {
      setError(e.code === 'PGRST116' ? 'No se encontró el cliente.' : 'No se pudo cargar la información del cliente.');
    } finally {
      setCargando(false);
    }
  }, [id]);

  useEffect(() => { cargar(); }, [cargar]);
  useTiempoReal(['pagos', 'cuotas', 'prestamos'], () => cargar(true));

  function abrirEdicion() {
    setContacto({
      telefono: cliente.telefono || '',
      correo: cliente.correo || '',
      direccion: cliente.direccion || '',
      tiene_ruc: !!cliente.ruc,
    });
    setErrorEdicion('');
    setEditando(true);
    setGuardado(false);
  }

  // Llegó con "Editar cliente" desde un préstamo: se abre la edición al cargar
  useEffect(() => {
    if (editarAlCargar && cliente && EDITAN.includes(rol)) {
      abrirEdicion();
      setEditarAlCargar(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editarAlCargar, cliente, rol]);

  async function guardarContacto(e) {
    e.preventDefault();
    setErrorEdicion('');
    if (!telefonoValido(contacto.telefono)) {
      return setErrorEdicion('El teléfono es obligatorio y debe tener 9 dígitos.');
    }
    if (contacto.correo && !/^\S+@\S+\.\S+$/.test(contacto.correo)) {
      return setErrorEdicion('El correo no es válido.');
    }
    setGuardando(true);
    // Marcar "Tiene RUC" por primera vez: SUNAT debe confirmar que la persona lo tiene y está activo
    if (cliente.tipo === 'natural' && contacto.tiene_ruc && !cliente.ruc) {
      const ruc = rucDeDni(cliente.dni);
      try {
        const d = await verificarRuc10(ruc);
        if (!d.activo) {
          setGuardando(false);
          return setErrorEdicion(`El RUC ${ruc} está ${d.estado || 'sin estado'} en SUNAT: no puede recibir facturas.`);
        }
      } catch (e) {
        setGuardando(false);
        return setErrorEdicion(`${e.message}.`);
      }
    }
    const { error: eU } = await supabase
      .from('clientes')
      .update({
        telefono: contacto.telefono.trim() || null,
        correo: contacto.correo.trim() || null,
        direccion: contacto.direccion.trim() || null,
        // persona natural: su RUC 10 (para factura) se forma con su DNI
        ...(cliente.tipo === 'natural' ? { ruc: contacto.tiene_ruc ? rucDeDni(cliente.dni) : null } : {}),
      })
      .eq('id', id);
    setGuardando(false);
    if (eU) return setErrorEdicion('No se pudo guardar el contacto.');
    setEditando(false);
    setGuardado(true);
    cargar();
  }

  if (cargando && !cliente) return <div className="estado-pantalla">Cargando…</div>;
  if (error) {
    return (
      <div className="pagina">
        <div className="alerta alerta-error" role="alert">{error}</div>
        <Link className="btn btn-sec btn-auto" to="/clientes">Volver a clientes</Link>
      </div>
    );
  }
  if (!cliente) return null;

  const esEmpresa = cliente.tipo === 'juridica';
  const activos = prestamos.filter((p) => p.estado === 'activo');
  const capitalActivo = activos.reduce((s, p) => s + Number(p.monto_capital), 0);
  const saldoTotal = activos.reduce((s, p) => s + Number(p.saldo_pendiente), 0);
  const disponible = Math.max(tope - capitalActivo, 0);
  const verPagos = VEN_PAGOS.includes(rol);
  const puedeEditar = EDITAN.includes(rol);
  const hoy = hoyLima();

  return (
    <div className="pagina pagina-ancha">
      <p className="migas"><Link to="/clientes">← Clientes</Link></p>

      {volverA && (
        <p style={{ margin: '0 0 .5rem' }}>
          <Link className="enlace-cliente" to={volverA}>← Volver al préstamo</Link>
        </p>
      )}
      {guardado && (
        <div className="alerta alerta-ok">
          Datos del cliente guardados.
          {volverA && <>{' '}<Link className="enlace-cliente" to={volverA}><strong>Volver al préstamo</strong></Link></>}
        </div>
      )}
      <div className="cabecera-pagina">
        <div>
          <h1>{cliente.nombre_mostrar}</h1>
          <p className="suave">
            <span className={`badge ${esEmpresa ? 'badge-empresa' : 'badge-natural'}`}>
              {esEmpresa ? 'Empresa' : 'Persona natural'}
            </span>{' '}
            {esEmpresa ? `RUC ${cliente.ruc}` : `DNI ${cliente.dni}${cliente.ruc ? ` · RUC ${cliente.ruc}` : ''}`}
            {' · '}Sede {nombreSede(sedes, cliente.sede)}
          </p>
        </div>
        {puedeEditar && (
          <Link className="btn btn-auto" to="/prestamos/nuevo" state={{ clienteId: cliente.id }}>
            Nuevo préstamo
          </Link>
        )}
      </div>

      <div className="resumen">
        <div className="resumen-item">
          <span className="suave chico">Capital activo</span>
          <strong>{soles(capitalActivo)}</strong>
        </div>
        <div className="resumen-item">
          <span className="suave chico">Cupo disponible (tope {soles(tope)})</span>
          <strong>{soles(disponible)}</strong>
        </div>
        <div className="resumen-item">
          <span className="suave chico">Saldo por pagar</span>
          <strong>{soles(saldoTotal)}</strong>
        </div>
        <div className="resumen-item">
          <span className="suave chico">Préstamos</span>
          <strong>{prestamos.length}</strong>
        </div>
      </div>

      <section className="tarjeta seccion">
        <div className="seccion-cab">
          <h2>Datos del cliente</h2>
          {puedeEditar && !editando && (
            <button className="btn btn-sec btn-auto btn-chico" onClick={abrirEdicion}>Editar datos</button>
          )}
        </div>

        {esEmpresa && cliente.representantes && (
          <dl className="datos">
            <div>
              <dt>Representante legal</dt>
              <dd>{cliente.representantes.apellidos} {cliente.representantes.nombres}</dd>
            </div>
            <div>
              <dt>DNI del representante</dt>
              <dd>{cliente.representantes.dni}</dd>
            </div>
          </dl>
        )}

        {!editando ? (
          <dl className="datos">
            <div><dt>Teléfono</dt><dd>{cliente.telefono || '—'}</dd></div>
            <div><dt>Correo</dt><dd>{cliente.correo || '—'}</dd></div>
            <div><dt>Dirección</dt><dd>{cliente.direccion || '—'}</dd></div>
            <div><dt>Registrado</dt><dd>{fecha(cliente.created_at?.slice(0, 10))}</dd></div>
          </dl>
        ) : (
          <form onSubmit={guardarContacto} noValidate>
            <div className="grid-2">
              <div className="campo">
                <label htmlFor="e_tel">Teléfono *</label>
                <input id="e_tel" type="tel" inputMode="numeric" maxLength={9} placeholder="9 dígitos" required value={contacto.telefono}
                  onChange={(e) => setContacto({ ...contacto, telefono: e.target.value.replace(/\D/g, '').slice(0, 9) })} />
              </div>
              <div className="campo">
                <label htmlFor="e_cor">Correo</label>
                <input id="e_cor" type="email" value={contacto.correo}
                  onChange={(e) => setContacto({ ...contacto, correo: e.target.value })} />
              </div>
            </div>
            <div className="campo">
              <label htmlFor="e_dir">Dirección</label>
              <input id="e_dir" value={contacto.direccion}
                onChange={(e) => setContacto({ ...contacto, direccion: e.target.value })} />
            </div>
            {!esEmpresa && (
              <label className="check">
                <input type="checkbox" checked={contacto.tiene_ruc}
                  onChange={(e) => setContacto({ ...contacto, tiene_ruc: e.target.checked })} />
                {' '}Tiene RUC {rucDeDni(cliente.dni)} (persona con negocio): podrá pedir factura · se confirma en SUNAT al guardar
              </label>
            )}
            {errorEdicion && <div className="alerta alerta-error" role="alert">{errorEdicion}</div>}
            <div className="acciones">
              <button className="btn btn-auto" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</button>
              <button type="button" className="btn btn-sec btn-auto" onClick={() => setEditando(false)}>Cancelar</button>
            </div>
          </form>
        )}
      </section>

      <section className="seccion">
        <h2>Préstamos</h2>
        {prestamos.length > 0 && <LeyendaColores />}
        {prestamos.length === 0 ? (
          <div className="tarjeta suave">Este cliente aún no tiene préstamos.</div>
        ) : (
          prestamos.map((p) => {
            const color = colorVencimiento(p.primer_vencimiento_pendiente, p.estado_actual !== 'cancelado', hoy);
            return (
            <details key={p.id} className={`tarjeta prestamo-det borde-${color}`}>
              <summary>
                <span className="prestamo-cod">{p.codigo}</span>
                <span className={`badge badge-${p.estado_actual}`}>{estadoTexto(p.estado_actual)}</span>
                {color !== 'negro' && color !== 'rojo' && <span className={`etiqueta-color etiqueta-${color}`}>{TEXTO_COLOR[color]}</span>}
                <span>Capital {soles(p.monto_capital)}</span>
                <span>Saldo {soles(p.saldo_pendiente)}</span>
                <span className="suave">{fecha(p.fecha_otorgamiento)} · {p.plazo_meses} cuotas</span>
              </summary>

              <div className="tabla-wrap tabla-interna">
                <table className="tabla">
                  <thead>
                    <tr><th>Cuota</th><th>Vence</th><th>Monto</th><th>Pagado</th><th>Saldo</th></tr>
                  </thead>
                  <tbody>
                    {(cuotas[p.id] || []).map((q) => {
                      const color = colorVencimiento(q.fecha_vencimiento, Number(q.saldo) > 0, hoy);
                      return (
                        <tr key={q.id} className={`fila-${color}${Number(q.saldo) > 0 ? '' : ' fila-pagada'}`}>
                          <td>{q.numero}</td>
                          <td>
                            {fecha(q.fecha_vencimiento)}
                            {TEXTO_COLOR[color] && <> <span className={`etiqueta-color etiqueta-${color}`}>{color === 'rojo' ? 'Vencida' : TEXTO_COLOR[color]}</span></>}
                          </td>
                          <td>{soles(q.monto)}</td>
                          <td>{soles(q.monto_pagado)}</td>
                          <td>{Number(q.saldo) === 0 ? <strong>✓ Pagada</strong> : soles(q.saldo)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
            );
          })
        )}
      </section>

      {verPagos && (
        <section className="seccion">
          <h2>Pagos</h2>
          <div className="tabla-wrap">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Código</th><th>Fecha</th><th>Préstamo</th><th>Cuota</th>
                  <th>Método</th><th>Importe</th><th>Saldo préstamo</th>
                </tr>
              </thead>
              <tbody>
                {pagos.length === 0 && (
                  <tr><td colSpan="7" className="tabla-vacia">Aún no hay pagos registrados.</td></tr>
                )}
                {pagos.map((g) => (
                  <tr key={g.id}>
                    <td>{g.codigo}</td>
                    <td>{fecha(g.fecha_pago)}</td>
                    <td>{g.prestamos?.codigo}</td>
                    <td>{g.cuotas?.numero}</td>
                    <td>{METODO[g.metodo] || g.metodo}</td>
                    <td>
                      {soles(cobrado(g))}
                      {Number(g.mora) > 0 && <div className="suave chico">incluye {soles(g.mora)} de mora</div>}
                    </td>
                    <td>{soles(g.saldo_prestamo)}</td>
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