import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useRol } from '../lib/useRol';
import { useSedes, nombreSede } from '../lib/sedes';
import { soles, fechaHora } from '../lib/fmt';
import { useConfirmar } from './Confirmar.jsx';

// Caja de efectivo por sede y reposición de fondos (54_caja_y_reposicion.sql).
//  - Asesor: ve la caja de su sede, pide reposición y registra lo que recibió.
//  - Gerente y administrador: ven la caja de cada sede y aprueban o rechazan.
//    El administrador además puede ajustar la caja al monto contado.

export const ESTADO_FONDOS = {
  solicitada: ['Solicitada', 'badge-pendiente'],
  enviada: ['Enviada', 'badge-natural'],
  recibida: ['Recibida', 'badge-vigente'],
  rechazada: ['Rechazada', 'badge-vencido'],
  cancelada: ['Cancelada', 'badge-cancelado'],
};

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
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    const [c, f] = await Promise.all([
      supabase.from('v_caja').select('*').order('nombre'),
      supabase.from('v_solicitudes_fondos').select('*').order('created_at', { ascending: false }).limit(300),
    ]);
    if (c.error || f.error) setError('No se pudo cargar la caja. ¿Ya se ejecutó el SQL 54?');
    setCajas(c.data || []);
    setFilas(f.data || []);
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
        ? <VistaGerente cajas={cajas} filas={filas} sedes={sedes} esAdmin={rol === 'administrador'} onHecho={hecho} />
        : <VistaAsesor caja={cajas[0]} filas={filas} onHecho={hecho} />}
    </>
  );
}

// ---------------------------------------------------------------- Asesor
function VistaAsesor({ caja, filas, onHecho }) {
  const [paso, setPaso] = useState('pedir');
  const enCurso = filas.find((f) => ['solicitada', 'enviada'].includes(f.estado));
  const enCamino = filas.find((f) => f.estado === 'enviada');

  if (!caja) return <div className="tarjeta">Tu sede todavía no tiene caja. Pide al administrador que la abra.</div>;

  return (
    <>
      <div className="tarjeta caja-actual">
        <span className="suave chico">Caja actual · {caja.nombre}</span>
        <strong className="caja-monto">{soles(caja.saldo)}</strong>
        <span className="suave chico">
          Hoy: cobrado en efectivo {soles(caja.cobrado_hoy)} · prestado {soles(caja.prestado_hoy)}
        </span>
      </div>

      <div className="segmentado pasos-caja" role="group" aria-label="Reposición">
        {[['pedir', '1 · Pedir reposición'], ['recibir', '2 · Registrar recepción'], ['historial', '3 · Historial de solicitudes']]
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
          <input id="h_desde" type="date" value={desde} onChange={(e) => setDesde(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="h_hasta">Hasta</label>
          <input id="h_hasta" type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} />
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
                <td><strong>{s.codigo}</strong></td>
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
function VistaGerente({ cajas, filas, sedes, esAdmin, onHecho }) {
  const pendientes = filas.filter((f) => f.estado === 'solicitada');
  return (
    <>
      <div className="cajas-sedes">
        {cajas.map((c) => (
          <div key={c.sede} className="tarjeta caja-actual">
            <span className="suave chico">Caja · {c.nombre}</span>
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

      <h2 style={{ marginTop: '1.5rem' }}>Historial</h2>
      <Historial filas={filas} sedes={sedes} onHecho={onHecho} />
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
