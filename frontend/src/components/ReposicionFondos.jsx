import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useRol } from '../lib/useRol';
import { useSedes, nombreSede } from '../lib/sedes';
import { soles, fecha, fechaHora, hoyLima } from '../lib/fmt';
import { useConfirmar } from './Confirmar.jsx';
import CampoFecha from './CampoFecha.jsx';

// Caja de efectivo por sede y reposición de fondos (54_caja_y_reposicion.sql).
// Apertura y cierre de caja (55_apertura_y_cierre_de_caja.sql).
//  - Asesor: abre y cierra la caja de su sede, pide reposición y registra lo que recibió.
//  - Gerente y administrador: ven la caja de cada sede y aprueban o rechazan.
//    El administrador además puede ajustar la caja al monto contado.

export const ESTADO_FONDOS = {
  solicitada: ['Solicitada', 'badge-pendiente'],
  enviada: ['Enviada', 'badge-natural'],
  recibida: ['Recibida', 'badge-vigente'],
  rechazada: ['Rechazada', 'badge-vencido'],
  cancelada: ['Cancelada', 'badge-cancelado'],
  no_atendida: ['No atendida', 'badge-extrajudicial'],
};

// Fecha de Lima (YYYY-MM-DD) de un instante
const diaLima = (t) => (t ? new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Lima' }) : '');

function EstadoCaja({ caja }) {
  return caja.abierta_at
    ? <span className="badge badge-vigente">Abierta</span>
    : <span className="badge badge-cancelado">Cerrada</span>;
}

const num = (v) => Number(v || 0);
const montoValido = (t) => /^\d+(\.\d{1,2})?$/.test(String(t).trim()) && Number(t) > 0;

function Estado({ s }) {
  const [texto, clase] = ESTADO_FONDOS[s.estado] || [s.estado, ''];
  return <span className={`badge ${clase}`}>{texto}</span>;
}

export default function ReposicionFondos() {
  const rol = useRol();
  const sedes = useSedes();
  const atiende = ['gerente', 'administrador'].includes(rol);

  const [cajas, setCajas] = useState([]);
  const [filas, setFilas] = useState([]);
  const [sesiones, setSesiones] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    const [c, f, ses] = await Promise.all([
      supabase.from('v_caja').select('*').order('nombre'),
      supabase.from('v_solicitudes_fondos').select('*').order('created_at', { ascending: false }).limit(300),
      supabase.from('v_caja_sesiones').select('*').order('abierta_at', { ascending: false }).limit(120),
    ]);
    if (c.error || f.error || ses.error) setError('No se pudo cargar la caja. ¿Ya se ejecutaron los SQL 54 y 55?');
    setCajas(c.data || []);
    setFilas(f.data || []);
    setSesiones(ses.data || []);
    setCargando(false);
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const hecho = (msg) => { setOk(msg); cargar(); };

  if (cargando && cajas.length === 0) return <p className="suave">Cargando…</p>;

  return (
    <>
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
      {ok && <div className="alerta alerta-ok">{ok}</div>}
      {atiende
        ? <VistaGerente cajas={cajas} filas={filas} sesiones={sesiones} sedes={sedes} esAdmin={rol === 'administrador'} onHecho={hecho} />
        : <VistaAsesor caja={cajas[0]} filas={filas} sesiones={sesiones} onHecho={hecho} />}
    </>
  );
}

// ---------------------------------------------------------------- Asesor
function VistaAsesor({ caja, filas, sesiones, onHecho }) {
  const [paso, setPaso] = useState('pedir');
  const enCurso = filas.find((f) => ['solicitada', 'enviada'].includes(f.estado));
  const enCamino = filas.find((f) => f.estado === 'enviada');

  if (!caja) return <div className="tarjeta">Tu sede todavía no tiene caja. Pide al administrador que la abra.</div>;

  return (
    <>
      <AbrirCerrar caja={caja} onHecho={onHecho} />

      <div className="segmentado pasos-caja" role="group" aria-label="Reposición">
        {[['pedir', '1 · Pedir reposición'], ['recibir', '2 · Registrar recepción'], ['historial', '3 · Historial de solicitudes'],
          ['cierres', '4 · Aperturas y cierres']]
          .map(([v, t]) => (
            <button key={v} type="button"
              className={paso === v ? 'activo' : ''} onClick={() => setPaso(v)}>
              {t}{v === 'recibir' && enCamino ? ' •' : ''}
            </button>
          ))}
      </div>

      {paso === 'pedir' && <Pedir caja={caja} enCurso={enCurso} onHecho={onHecho} />}
      {paso === 'recibir' && <Recibir envio={enCamino} onHecho={onHecho} />}
      {paso === 'historial' && <Historial filas={filas} onHecho={onHecho} puedeCancelar />}
      {paso === 'cierres' && <Cierres sesiones={sesiones} />}
    </>
  );
}

function Pedir({ caja, enCurso, onHecho }) {
  const falta = Math.max(0, num(caja.tope) - num(caja.saldo));
  const [monto, setMonto] = useState(falta > 0 ? falta.toFixed(2) : '');
  const [comentario, setComentario] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [confirmar, dialogo] = useConfirmar();

  async function pedir() {
    setError('');
    if (!montoValido(monto)) return setError('Escribe el monto a pedir (mayor que cero, hasta 2 decimales).');
    const seguro = await confirmar({
      titulo: '¿Pedir la reposición al gerente?',
      mensaje: 'El gerente la verá en Solicitudes. Hasta que la atienda no podrás pedir otra.',
      detalle: [['Monto', soles(monto)], ['Caja actual', soles(caja.saldo)]],
      accion: `Pedir ${soles(monto)}`,
    });
    if (!seguro) return;
    setGuardando(true);
    const { error: e } = await supabase.rpc('pedir_reposicion', { p_monto: Number(monto), p_comentario: comentario });
    setGuardando(false);
    if (e) return setError(e.message);
    onHecho(`Reposición de ${soles(monto)} enviada al gerente.`);
  }

  return (
    <div className="tarjeta">
      {dialogo}
      <h2>Pedir la reposición</h2>
      <table className="tabla-resumen">
        <tbody>
          <tr><td>Caja actual</td><td>{soles(caja.saldo)}</td></tr>
          <tr><td>Tope de caja</td><td>{soles(caja.tope)}</td></tr>
          <tr className="total"><td>Falta para el tope (referencia)</td><td>{soles(falta)}</td></tr>
        </tbody>
      </table>
      <p className="suave chico">La caja actual ya incluye {soles(caja.cobrado_hoy)} de cuotas cobradas hoy en efectivo.</p>

      {enCurso ? (
        <div className="alerta alerta-aviso">
          Ya tienes la solicitud <strong>{enCurso.codigo}</strong> en curso (<Estado s={enCurso} />). Podrás pedir otra cuando termine.
        </div>
      ) : (
        <>
          <div className="grid-2">
            <div className="campo">
              <label htmlFor="rep_monto">Monto a pedir (S/)</label>
              <input id="rep_monto" inputMode="decimal" value={monto}
                onChange={(e) => setMonto(e.target.value.replace(/[^\d.]/g, ''))} />
            </div>
            <div className="campo">
              <label htmlFor="rep_com">Comentario (opcional)</label>
              <input id="rep_com" value={comentario} maxLength={200} onChange={(e) => setComentario(e.target.value)}
                placeholder="Ej.: muchos préstamos programados mañana" />
            </div>
          </div>
          {error && <div className="alerta alerta-error" role="alert">{error}</div>}
          <div className="acciones">
            <button className="btn btn-auto" disabled={guardando} onClick={pedir}>
              {guardando ? 'Enviando…' : 'Pedir reposición'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function Recibir({ envio, onHecho }) {
  const [monto, setMonto] = useState(envio ? num(envio.monto_enviado).toFixed(2) : '');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [confirmar, dialogo] = useConfirmar();

  if (!envio) return <div className="tarjeta">No hay ningún envío en camino.</div>;

  async function recibir() {
    setError('');
    if (!montoValido(monto)) return setError('Escribe el monto que recibiste.');
    const diferencia = num(envio.monto_enviado) - Number(monto);
    const seguro = await confirmar({
      titulo: '¿Recibiste el dinero?',
      mensaje: 'Cuenta el efectivo antes de confirmar: el monto entra a la caja y no se puede deshacer.',
      detalle: [['Enviado', soles(envio.monto_enviado)], ['Recibido', soles(monto)],
        ...(diferencia > 0 ? [['Falta', soles(diferencia)]] : [])],
      accion: `Sí, recibí ${soles(monto)}`,
      cancelar: 'No, volver',
    });
    if (!seguro) return;
    setGuardando(true);
    const { error: e } = await supabase.rpc('recibir_reposicion', { p_id: envio.id, p_monto: Number(monto) });
    setGuardando(false);
    if (e) return setError(e.message);
    onHecho(`Recepción registrada: ${soles(monto)} entraron a la caja.`);
  }

  return (
    <div className="tarjeta">
      {dialogo}
      <h2>Registrar recepción · {envio.codigo}</h2>
      <p>
        {envio.gerente || 'El gerente'} envió <strong>{soles(envio.monto_enviado)}</strong> el {fechaHora(envio.enviado_at)}
        {envio.respuesta && <> · “{envio.respuesta}”</>}.
      </p>
      <div className="campo" style={{ maxWidth: 280 }}>
        <label htmlFor="rec_monto">Monto recibido (S/)</label>
        <input id="rec_monto" inputMode="decimal" value={monto}
          onChange={(e) => setMonto(e.target.value.replace(/[^\d.]/g, ''))} />
      </div>
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
      <div className="acciones">
        <button className="btn btn-auto" disabled={guardando} onClick={recibir}>
          {guardando ? 'Guardando…' : 'Registrar recepción'}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Historial
function Historial({ filas, onHecho, puedeCancelar = false, sedes = null }) {
  const [estado, setEstado] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [confirmar, dialogo] = useConfirmar();
  const [error, setError] = useState('');

  const vistas = useMemo(() => filas.filter((f) => {
    const dia = String(f.created_at).slice(0, 10);
    return (!estado || f.estado === estado) && (!desde || dia >= desde) && (!hasta || dia <= hasta);
  }), [filas, estado, desde, hasta]);

  async function cancelar(s) {
    const seguro = await confirmar({
      titulo: `¿Cancelar la solicitud ${s.codigo}?`, accion: 'Cancelar solicitud', cancelar: 'No', peligro: true,
    });
    if (!seguro) return;
    const { error: e } = await supabase.rpc('cancelar_reposicion', { p_id: s.id });
    if (e) return setError(e.message);
    onHecho(`Solicitud ${s.codigo} cancelada.`);
  }

  return (
    <div className="tarjeta">
      {dialogo}
      <div className="grid-3">
        <div className="campo">
          <label htmlFor="h_estado">Estado</label>
          <select id="h_estado" value={estado} onChange={(e) => setEstado(e.target.value)}>
            <option value="">Todos</option>
            {Object.entries(ESTADO_FONDOS).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="h_desde">Desde</label>
          <CampoFecha id="h_desde" value={desde} onChange={(e) => setDesde(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="h_hasta">Hasta</label>
          <CampoFecha id="h_hasta" value={hasta} onChange={(e) => setHasta(e.target.value)} />
        </div>
      </div>
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
      <div className="tabla-wrap">
        <table className="tabla">
          <thead>
            <tr>
              <th>Código</th><th>Pedida</th>{sedes && <th>Sede</th>}<th>Solicitante</th>
              <th>Pedido</th><th>Enviado</th><th>Recibido</th><th>Estado</th>{puedeCancelar && <th></th>}
            </tr>
          </thead>
          <tbody>
            {vistas.length === 0 && (
              <tr><td colSpan="9" className="tabla-vacia">No hay solicitudes de reposición.</td></tr>
            )}
            {vistas.map((s) => (
              <tr key={s.id}>
                <td><strong>{s.codigo}</strong>{s.automatica && <div className="suave chico">Al cerrar caja</div>}</td>
                <td>{fechaHora(s.created_at)}{s.comentario && <div className="chico">“{s.comentario}”</div>}</td>
                {sedes && <td>{nombreSede(sedes, s.sede)}</td>}
                <td>{s.solicitante || '—'}</td>
                <td>{soles(s.monto_pedido)}</td>
                <td>{s.monto_enviado ? soles(s.monto_enviado) : '—'}</td>
                <td>
                  {s.monto_recibido ? soles(s.monto_recibido) : '—'}
                  {s.monto_recibido && num(s.monto_recibido) < num(s.monto_enviado) && (
                    <div className="txt-error chico">Faltó {soles(num(s.monto_enviado) - num(s.monto_recibido))}</div>
                  )}
                </td>
                <td>
                  <Estado s={s} />
                  {s.gerente && s.estado !== 'cancelada' && <div className="suave chico">por {s.gerente}</div>}
                  {s.respuesta && <div className="chico">“{s.respuesta}”</div>}
                </td>
                {puedeCancelar && (
                  <td className="celda-acciones">
                    {s.estado === 'solicitada' && (
                      <button className="btn btn-sec btn-auto btn-chico" onClick={() => cancelar(s)}>Cancelar</button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Gerente
function VistaGerente({ cajas, filas, sesiones, sedes, esAdmin, onHecho }) {
  const pendientes = filas.filter((f) => f.estado === 'solicitada');
  return (
    <>
      <div className="cajas-sedes">
        {cajas.map((c) => (
          <div key={c.sede} className="tarjeta caja-actual">
            <span className="suave chico">Caja · {c.nombre} <EstadoCaja caja={c} /></span>
            <strong className={`caja-monto ${num(c.saldo) < num(c.tope) * 0.2 ? 'txt-error' : ''}`}>{soles(c.saldo)}</strong>
            <span className="suave chico">Hoy: cobrado {soles(c.cobrado_hoy)} · prestado {soles(c.prestado_hoy)}</span>
            {esAdmin && <AjustarCaja caja={c} onHecho={onHecho} />}
          </div>
        ))}
      </div>

      <h2>Por atender ({pendientes.length})</h2>
      {pendientes.length === 0
        ? <div className="tarjeta suave">No hay reposiciones pendientes.</div>
        : pendientes.map((s) => <Atender key={s.id} s={s} sedes={sedes} caja={cajas.find((c) => c.sede === s.sede)} onHecho={onHecho} />)}

      <h2 style={{ marginTop: '1.5rem' }}>Historial de reposiciones</h2>
      <Historial filas={filas} sedes={sedes} onHecho={onHecho} />

      <h2 style={{ marginTop: '1.5rem' }}>Aperturas y cierres de caja</h2>
      <Cierres sesiones={sesiones} conSede />
    </>
  );
}

function Atender({ s, sedes, caja, onHecho }) {
  const [modo, setModo] = useState(null);   // 'enviar' | 'rechazar'
  const [monto, setMonto] = useState(num(s.monto_pedido).toFixed(2));
  const [texto, setTexto] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [confirmar, dialogo] = useConfirmar();

  async function resolver() {
    setError('');
    if (modo === 'enviar' && !montoValido(monto)) return setError('Escribe el monto que envías.');
    if (modo === 'rechazar' && !texto.trim()) return setError('Indica el motivo del rechazo.');
    const seguro = await confirmar(modo === 'enviar'
      ? {
          titulo: `¿Enviar ${soles(monto)} a ${nombreSede(sedes, s.sede)}?`,
          mensaje: 'La caja de la sede sube cuando el asesor registre que lo recibió.',
          detalle: [['Pedido', soles(s.monto_pedido)], ['Envías', soles(monto)]],
          accion: `Aprobar y enviar ${soles(monto)}`,
        }
      : {
          titulo: `¿Rechazar la solicitud ${s.codigo}?`,
          detalle: [['Motivo', texto.trim()]], accion: 'Rechazar', peligro: true,
        });
    if (!seguro) return;
    setGuardando(true);
    const { error: e } = modo === 'enviar'
      ? await supabase.rpc('enviar_reposicion', { p_id: s.id, p_monto: Number(monto), p_respuesta: texto })
      : await supabase.rpc('rechazar_reposicion', { p_id: s.id, p_motivo: texto });
    setGuardando(false);
    if (e) return setError(e.code === '42501' ? 'Tu rol no puede atender reposiciones.' : e.message);
    onHecho(modo === 'enviar' ? `Reposición ${s.codigo} aprobada: ${soles(monto)} en camino.` : `Reposición ${s.codigo} rechazada.`);
  }

  return (
    <div className="tarjeta" style={{ marginBottom: '.75rem' }}>
      {dialogo}
      <div className="fila-solicitud">
        <div>
          <strong>{s.codigo}</strong> · {nombreSede(sedes, s.sede)} · pide <strong>{soles(s.monto_pedido)}</strong>
          <div className="suave chico">
            {s.solicitante || '—'} · {fechaHora(s.created_at)} · caja al pedir {soles(s.caja_al_pedir)}
            {caja && <> · caja ahora {soles(caja.saldo)}</>}
          </div>
          {s.comentario && <div className="chico">“{s.comentario}”</div>}
        </div>
        <div className="acciones">
          <button className="btn btn-auto btn-chico" onClick={() => setModo(modo === 'enviar' ? null : 'enviar')}>Aprobar</button>
          <button className="btn btn-sec btn-auto btn-chico" onClick={() => setModo(modo === 'rechazar' ? null : 'rechazar')}>Rechazar</button>
        </div>
      </div>
      {modo && (
        <>
          <div className="grid-2" style={{ marginTop: '.75rem' }}>
            {modo === 'enviar' && (
              <div className="campo">
                <label htmlFor={`m${s.id}`}>Monto que envías (S/)</label>
                <input id={`m${s.id}`} inputMode="decimal" value={monto}
                  onChange={(e) => setMonto(e.target.value.replace(/[^\d.]/g, ''))} />
              </div>
            )}
            <div className="campo">
              <label htmlFor={`t${s.id}`}>{modo === 'enviar' ? 'Comentario (opcional)' : 'Motivo del rechazo'}</label>
              <input id={`t${s.id}`} value={texto} maxLength={200} onChange={(e) => setTexto(e.target.value)} />
            </div>
          </div>
          {error && <div className="alerta alerta-error" role="alert">{error}</div>}
          <div className="acciones">
            <button className="btn btn-auto btn-chico" disabled={guardando} onClick={resolver}>
              {guardando ? 'Guardando…' : modo === 'enviar' ? `Aprobar y enviar ${soles(monto || 0)}` : 'Rechazar solicitud'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function AjustarCaja({ caja, onHecho }) {
  const [abierto, setAbierto] = useState(false);
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const [confirmar, dialogo] = useConfirmar();

  async function ajustar() {
    setError('');
    if (!/^\d+(\.\d{1,2})?$/.test(monto.trim())) return setError('Escribe el monto contado.');
    if (!motivo.trim()) return setError('Indica el motivo.');
    const seguro = await confirmar({
      titulo: `¿Dejar la caja de ${caja.nombre} en ${soles(monto)}?`,
      detalle: [['Caja según el sistema', soles(caja.saldo)], ['Contado', soles(monto)], ['Motivo', motivo.trim()]],
      accion: 'Ajustar caja',
    });
    if (!seguro) return;
    const { error: e } = await supabase.rpc('ajustar_caja', { p_sede: caja.sede, p_saldo: Number(monto), p_motivo: motivo });
    if (e) return setError(e.message);
    setAbierto(false);
    onHecho(`Caja de ${caja.nombre} ajustada a ${soles(monto)}.`);
  }

  if (!abierto) {
    return <button className="btn btn-sec btn-auto btn-chico" style={{ marginTop: '.5rem' }} onClick={() => setAbierto(true)}>Ajustar al contado</button>;
  }
  return (
    <div style={{ marginTop: '.5rem' }}>
      {dialogo}
      <div className="campo">
        <label htmlFor={`aj${caja.sede}`}>Monto contado (S/)</label>
        <input id={`aj${caja.sede}`} inputMode="decimal" value={monto} onChange={(e) => setMonto(e.target.value.replace(/[^\d.]/g, ''))} />
      </div>
      <div className="campo">
        <label htmlFor={`am${caja.sede}`}>Motivo</label>
        <input id={`am${caja.sede}`} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: arqueo de caja" />
      </div>
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
      <div className="acciones">
        <button className="btn btn-auto btn-chico" onClick={ajustar}>Ajustar</button>
        <button className="btn btn-sec btn-auto btn-chico" onClick={() => setAbierto(false)}>Cancelar</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Apertura y cierre (55)
function AbrirCerrar({ caja, onHecho }) {
  // desde el Inicio, "Cerrar caja" llega con el formulario de cierre ya abierto
  const location = useLocation();
  const [cerrando, setCerrando] = useState(!!location.state?.cerrarCaja && !!caja.abierta_at);
  const [contado, setContado] = useState('');
  const [obs, setObs] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [confirmar, dialogo] = useConfirmar();
  const abierta = !!caja.abierta_at;
  const deOtroDia = abierta && diaLima(caja.abierta_at) < hoyLima();
  const contadoOk = /^\d+(\.\d{1,2})?$/.test(contado.trim());
  const diferencia = contadoOk ? Math.round((Number(contado) - num(caja.saldo)) * 100) / 100 : 0;
  const falta = contadoOk ? Math.max(0, num(caja.tope) - Number(contado)) : 0;

  async function abrir() {
    setError('');
    const seguro = await confirmar({
      titulo: `¿Abrir la caja de ${caja.nombre}?`,
      mensaje: 'Cuenta el efectivo: la caja abre con lo que quedó en el último cierre.',
      detalle: [['Efectivo en caja', soles(caja.saldo)]],
      accion: 'Abrir caja',
    });
    if (!seguro) return;
    setGuardando(true);
    const { error: e } = await supabase.rpc('abrir_caja');
    setGuardando(false);
    if (e) return setError(e.message);
    onHecho(`Caja abierta con ${soles(caja.saldo)}. Ya puedes entregar préstamos y cobrar en efectivo.`);
  }

  async function cerrar() {
    setError('');
    if (!contadoOk) return setError('Escribe el efectivo que contaste (hasta 2 decimales).');
    if (diferencia !== 0 && !obs.trim()) return setError('Lo contado no coincide con el sistema: explica la diferencia.');
    const seguro = await confirmar({
      titulo: `¿Cerrar la caja de ${caja.nombre}?`,
      mensaje: 'Queda registrado el arqueo del día. La caja se vuelve a abrir sola con el siguiente préstamo o cobro en efectivo.',
      detalle: [
        ['Según el sistema', soles(caja.saldo)],
        ['Contado', soles(contado)],
        ...(diferencia !== 0 ? [[diferencia < 0 ? 'Faltante' : 'Sobrante', soles(Math.abs(diferencia))]] : []),
        ...(falta > 0 ? [['Se pedirá reposición por', soles(falta)]] : []),
      ],
      nota: 'Si tienes una reposición sin atender, quedará como "No atendida".',
      accion: 'Cerrar caja',
      cancelar: 'No, volver',
    });
    if (!seguro) return;
    setGuardando(true);
    const { data, error: e } = await supabase.rpc('cerrar_caja', { p_contado: Number(contado), p_observacion: obs });
    setGuardando(false);
    if (e) return setError(e.message);
    setCerrando(false); setContado(''); setObs('');
    onHecho(`Caja cerrada con ${soles(contado)}.`
      + (data?.reposicion ? ` Se pidió la reposición ${data.reposicion} por ${soles(data.monto_reposicion)} para abrir mañana.` : ''));
  }

  return (
    <div className="tarjeta caja-actual caja-sesion">
      {dialogo}
      <span className="suave chico">Caja actual · {caja.nombre} <EstadoCaja caja={caja} /></span>
      <strong className="caja-monto">{soles(caja.saldo)}</strong>
      <span className="suave chico">
        {abierta ? `Abierta desde ${fechaHora(caja.abierta_at)}` : caja.ultimo_cierre ? `Cerrada el ${fechaHora(caja.ultimo_cierre)}` : 'Sin abrir todavía'}
        {' · '}Hoy: cobrado en efectivo {soles(caja.cobrado_hoy)} · prestado {soles(caja.prestado_hoy)}
      </span>
      {deOtroDia && (
        <div className="alerta alerta-aviso">La caja quedó abierta desde el {fecha(diaLima(caja.abierta_at))}: ciérrala con el conteo de ese día.</div>
      )}
      {!abierta && (
        <p className="ayuda ayuda-aviso">La caja se abre sola con el siguiente préstamo o cobro en efectivo; también puedes abrirla ahora.</p>
      )}

      {abierta && cerrando && (
        <div className="cierre-form">
          <div className="campo">
            <label htmlFor="cierre_contado">Efectivo contado (S/)</label>
            <input id="cierre_contado" inputMode="decimal" value={contado} autoFocus
              onChange={(e) => setContado(e.target.value.replace(/[^\d.]/g, ''))} />
          </div>
          {contadoOk && diferencia !== 0 && (
            <p className={`ayuda ${diferencia < 0 ? 'txt-error' : 'ayuda-aviso'}`}>
              {diferencia < 0 ? 'Faltan' : 'Sobran'} {soles(Math.abs(diferencia))} respecto al sistema ({soles(caja.saldo)}).
            </p>
          )}
          {contadoOk && diferencia === 0 && <p className="ayuda txt-ok">Cuadra con el sistema.</p>}
          <div className="campo">
            <label htmlFor="cierre_obs">Observación{diferencia !== 0 ? ' (obligatoria)' : ' (opcional)'}</label>
            <input id="cierre_obs" value={obs} maxLength={200} onChange={(e) => setObs(e.target.value)} />
          </div>
          {contadoOk && falta > 0 && (
            <p className="ayuda">Al cerrar se pedirá sola una reposición de {soles(falta)} para abrir mañana con {soles(caja.tope)}.</p>
          )}
        </div>
      )}

      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
      <div className="acciones">
        {!abierta && <button className="btn btn-auto" disabled={guardando} onClick={abrir}>{guardando ? 'Abriendo…' : 'Abrir caja'}</button>}
        {abierta && !cerrando && <button className="btn btn-sec btn-auto" onClick={() => setCerrando(true)}>Cerrar caja</button>}
        {abierta && cerrando && (
          <>
            <button className="btn btn-auto" disabled={guardando} onClick={cerrar}>{guardando ? 'Cerrando…' : 'Cerrar caja'}</button>
            <button className="btn btn-sec btn-auto" onClick={() => { setCerrando(false); setError(''); }}>Cancelar</button>
          </>
        )}
      </div>
    </div>
  );
}

function Cierres({ sesiones, conSede = false }) {
  return (
    <div className="tarjeta">
      <div className="tabla-wrap">
        <table className="tabla">
          <thead>
            <tr>
              {conSede && <th>Sede</th>}<th>Abierta</th><th>Apertura</th><th>Cerrada</th>
              <th>Sistema</th><th>Contado</th><th>Diferencia</th><th>Reposición</th>
            </tr>
          </thead>
          <tbody>
            {sesiones.length === 0 && <tr><td colSpan="8" className="tabla-vacia">Todavía no hay aperturas.</td></tr>}
            {sesiones.map((c) => (
              <tr key={c.id}>
                {conSede && <td>{c.sede_nombre}</td>}
                <td>{fechaHora(c.abierta_at)}<div className="suave chico">{c.abrio || '—'}</div></td>
                <td>{soles(c.saldo_apertura)}</td>
                <td>
                  {c.cerrada_at ? <>{fechaHora(c.cerrada_at)}<div className="suave chico">{c.cerro || '—'}</div></>
                    : <span className="badge badge-vigente">Abierta</span>}
                </td>
                <td>{c.saldo_sistema != null ? soles(c.saldo_sistema) : '—'}</td>
                <td>{c.efectivo_contado != null ? soles(c.efectivo_contado) : '—'}</td>
                <td>
                  {c.diferencia == null ? '—' : num(c.diferencia) === 0 ? <span className="txt-ok">Cuadra</span>
                    : <span className={num(c.diferencia) < 0 ? 'txt-error' : ''}>{num(c.diferencia) < 0 ? 'Faltó ' : 'Sobró '}{soles(Math.abs(num(c.diferencia)))}</span>}
                  {c.observacion && <div className="chico">“{c.observacion}”</div>}
                </td>
                <td>{c.reposicion_codigo || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
