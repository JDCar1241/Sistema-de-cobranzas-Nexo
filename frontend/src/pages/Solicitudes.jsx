import { Fragment, useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useRol } from '../lib/useRol';
import { useSedes, nombreSede } from '../lib/sedes';
import { soles, fechaHora } from '../lib/fmt';
import { useConfirmar } from '../components/Confirmar.jsx';
import ReposicionFondos from '../components/ReposicionFondos.jsx';

const RESUELVEN = ['gerente', 'administrador'];

// Qué límite supera la solicitud (14_solicitudes_causa.sql; las antiguas no lo tienen)
function Causa({ s }) {
  if (s.supera_limite_diario == null && s.supera_tope_cliente == null) return <span className="suave">—</span>;
  const n = (v) => Number(v || 0);
  return (
    <>
      {s.supera_limite_diario && (
        <div>
          <span className="badge badge-pendiente">Límite diario</span>
          <div className="suave chico">
            El asesor ya prestó {soles(n(s.otorgado_hoy))} de {soles(n(s.limite_diario))} ese día
          </div>
        </div>
      )}
      {s.supera_tope_cliente && (
        <div style={{ marginTop: s.supera_limite_diario ? '.35rem' : 0 }}>
          <span className="badge badge-pendiente">Tope del cliente</span>
          <div className="suave chico">
            El cliente ya debe {soles(n(s.capital_activo))} de {soles(n(s.tope_cliente))}; quedaría en{' '}
            {soles(n(s.capital_activo) + n(s.monto))}
          </div>
        </div>
      )}
      {!s.supera_limite_diario && !s.supera_tope_cliente && (
        <span className="suave chico">No superaba ningún límite al enviarla</span>
      )}
    </>
  );
}
const ESTADO = {
  pendiente: ['Pendiente', 'badge-pendiente'],
  aprobada: ['Aprobada', 'badge-vigente'],
  rechazada: ['Rechazada', 'badge-vencido'],
};

// Lo que se pide al gerente: préstamos que superan un límite y reposición de fondos de caja (54)
export default function Solicitudes() {
  const rol = useRol();
  const resuelve = RESUELVEN.includes(rol);
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'fondos' ? 'fondos' : 'prestamos';

  return (
    <div className="pagina pagina-ancha">
      <div className="cabecera-pagina">
        <div>
          <h1>Solicitudes</h1>
          <p className="suave">
            {tab === 'fondos'
              ? (resuelve
                  ? 'Efectivo en la caja de cada sede y pedidos de reposición de los asesores.'
                  : 'Efectivo en la caja de tu sede: pide reposición al gerente y registra cuando llegue.')
              : (resuelve
                  ? 'Préstamos que superan el límite diario del asesor. Al aprobar, el préstamo se registra con fecha de hoy.'
                  : 'Tus préstamos enviados al gerente por superar el límite diario.')}
          </p>
        </div>
        {!resuelve && tab === 'prestamos' && <Link className="btn btn-auto" to="/prestamos/nuevo">Registrar préstamo</Link>}
      </div>

      <div className="pestanas-pagina" role="tablist" aria-label="Tipo de solicitud">
        {[['prestamos', 'Préstamos'], ['fondos', 'Reposición de fondos']].map(([v, t]) => (
          <button key={v} type="button" role="tab" aria-selected={tab === v} className={tab === v ? 'activo' : ''}
            onClick={() => setParams(v === 'fondos' ? { tab: 'fondos' } : {}, { replace: true })}>{t}</button>
        ))}
      </div>

      {tab === 'fondos' ? <ReposicionFondos /> : <SolicitudesPrestamo />}
    </div>
  );
}

function SolicitudesPrestamo() {
  const rol = useRol();
  const sedes = useSedes();
  const resuelve = RESUELVEN.includes(rol);

  const [vista, setVista] = useState(resuelve ? 'pendiente' : 'todas');
  const [filas, setFilas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [ok, setOk] = useState(null);

  const [abierta, setAbierta] = useState(null);   // { id, aprobar }
  const [respuesta, setRespuesta] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');
  const [confirmar, dialogo] = useConfirmar();

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    let c = supabase.from('v_solicitudes').select('*').order('created_at', { ascending: false }).limit(200);
    if (vista === 'pendiente') c = c.eq('estado', 'pendiente');
    else if (vista === 'resueltas') c = c.neq('estado', 'pendiente');
    const { data, error: e } = await c;
    if (e) setError('No se pudieron cargar las solicitudes.');
    else setFilas(data || []);
    setCargando(false);
  }, [vista]);

  useEffect(() => { cargar(); }, [cargar]);

  function abrir(id, aprobar) {
    setAbierta(abierta?.id === id && abierta.aprobar === aprobar ? null : { id, aprobar });
    setRespuesta('');
    setErrorForm('');
    setOk(null);
  }

  async function resolver(s) {
    if (!abierta.aprobar && !respuesta.trim()) return setErrorForm('Indica el motivo del rechazo.');
    const seguro = await confirmar(abierta.aprobar
      ? {
          titulo: `¿Aprobar el préstamo de ${s.cliente}?`,
          mensaje: 'El préstamo se registra al instante con su cronograma. No se puede deshacer.',
          detalle: [['Monto', soles(s.monto)], ['Cuotas', String(s.plazo)]],
          accion: `Aprobar ${soles(s.monto)}`,
        }
      : {
          titulo: `¿Rechazar la solicitud de ${s.cliente}?`,
          mensaje: 'El asesor verá el motivo. Si cambias de opinión, tendrá que enviar otra solicitud.',
          detalle: [['Monto', soles(s.monto)], ['Motivo', respuesta.trim()]],
          accion: 'Rechazar',
          peligro: true,
        });
    if (!seguro) return;
    setGuardando(true);
    setErrorForm('');
    const { data: prestamoId, error: e } = await supabase.rpc('resolver_solicitud', {
      p_id: s.id, p_aprobar: abierta.aprobar, p_respuesta: respuesta.trim(),
    });
    setGuardando(false);
    if (e) return setErrorForm(e.code === '42501' ? 'Tu rol no puede resolver solicitudes.' : e.message);
    setOk({ aprobada: abierta.aprobar, cliente: s.cliente, prestamoId });
    setAbierta(null);
    cargar();
  }

  const vistas = resuelve
    ? [['pendiente', 'Pendientes'], ['resueltas', 'Resueltas']]
    : [['todas', 'Todas'], ['pendiente', 'Pendientes'], ['resueltas', 'Resueltas']];

  return (
    <>
      {dialogo}

      {ok && (
        <div className="alerta alerta-ok">
          {ok.aprobada ? (
            <>
              Solicitud de <strong>{ok.cliente}</strong> aprobada: el préstamo ya fue registrado.{' '}
              <Link className="enlace-cliente" to={`/prestamos/${ok.prestamoId}`}><strong>Ver préstamo</strong></Link>
              {' · '}
              <Link className="enlace-cliente" to={`/prestamos/${ok.prestamoId}/contrato`}><strong>Imprimir contrato</strong></Link>
            </>
          ) : (
            <>Solicitud de <strong>{ok.cliente}</strong> rechazada.</>
          )}
        </div>
      )}

      <div className="barra-filtros">
        <div className="segmentado" role="group" aria-label="Estado de la solicitud">
          {vistas.map(([v, t]) => (
            <button key={v} type="button" className={vista === v ? 'activo' : ''} onClick={() => setVista(v)}>{t}</button>
          ))}
        </div>
      </div>

      {error && <div className="alerta alerta-error" role="alert">{error}</div>}

      <div className="tabla-wrap">
        <table className="tabla">
          <thead>
            <tr>
              <th>Fecha</th><th>Cliente</th><th>Sede</th><th>Monto</th><th>Cuotas</th>
              <th>Supera</th><th>Solicitante</th><th>Estado</th><th></th>
            </tr>
          </thead>
          <tbody>
            {cargando && <tr><td colSpan="9" className="tabla-vacia">Cargando…</td></tr>}
            {!cargando && filas.length === 0 && (
              <tr><td colSpan="9" className="tabla-vacia">
                {vista === 'pendiente' ? 'No hay solicitudes pendientes.' : 'No hay solicitudes.'}
              </td></tr>
            )}
            {!cargando && filas.map((s) => {
              const [texto, clase] = ESTADO[s.estado] || [s.estado, ''];
              const formAbierto = abierta?.id === s.id;
              return (
                <Fragment key={s.id}>
                  <tr>
                    <td>{fechaHora(s.created_at)}</td>
                    <td>
                      <Link className="enlace-cliente" to={`/clientes/${s.cliente_id}`}><strong>{s.cliente}</strong></Link>
                      <div className="suave chico">{s.tipo_cliente === 'juridica' ? `RUC ${s.ruc}` : `DNI ${s.dni}`}</div>
                      {s.motivo && <div className="chico">“{s.motivo}”</div>}
                    </td>
                    <td>{nombreSede(sedes, s.sede)}</td>
                    <td><strong>{soles(s.monto)}</strong></td>
                    <td>{s.plazo}</td>
                    <td><Causa s={s} /></td>
                    <td>{s.solicitante || '—'}</td>
                    <td>
                      <span className={`badge ${clase}`}>{texto}</span>
                      {s.estado !== 'pendiente' && (
                        <div className="suave chico">
                          {s.revisor ? `por ${s.revisor}, ` : ''}{fechaHora(s.revisado_at)}
                        </div>
                      )}
                      {s.respuesta && <div className="chico">“{s.respuesta}”</div>}
                    </td>
                    <td className="celda-acciones">
                      {s.prestamo_id && (
                        <Link className="enlace-cliente" to={`/prestamos/${s.prestamo_id}`}>{s.prestamo_codigo}</Link>
                      )}
                      {resuelve && s.estado === 'pendiente' && (
                        <>
                          <button className="btn btn-auto btn-chico" onClick={() => abrir(s.id, true)}>Aprobar</button>
                          <button className="btn btn-sec btn-auto btn-chico" onClick={() => abrir(s.id, false)}>Rechazar</button>
                        </>
                      )}
                    </td>
                  </tr>
                  {formAbierto && (
                    <tr className="fila-form">
                      <td colSpan="9">
                        <div className="campo">
                          <label htmlFor={`r${s.id}`}>
                            {abierta.aprobar ? 'Comentario (opcional)' : 'Motivo del rechazo'}
                          </label>
                          <input id={`r${s.id}`} value={respuesta} onChange={(e) => setRespuesta(e.target.value)} />
                        </div>
                        {errorForm && <div className="alerta alerta-error" role="alert">{errorForm}</div>}
                        <div className="acciones" style={{ marginTop: '.5rem' }}>
                          <button className="btn btn-auto btn-chico" disabled={guardando} onClick={() => resolver(s)}>
                            {guardando ? 'Guardando…'
                              : abierta.aprobar ? `Aprobar y registrar ${soles(s.monto)}` : 'Rechazar solicitud'}
                          </button>
                          <button className="btn btn-sec btn-auto btn-chico" onClick={() => setAbierta(null)}>Cancelar</button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
