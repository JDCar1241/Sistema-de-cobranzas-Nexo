import { Fragment, useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useRol } from '../lib/useRol';
import { useSedes, useVeTodas, nombreSede } from '../lib/sedes';
import { fechaHora, soles } from '../lib/fmt';
import SelectorSede from '../components/SelectorSede.jsx';

const RESPONDEN = ['gerente', 'administrador'];
const DIAS_ALERTA = 10;
const ESTADO = {
  pendiente: ['Pendiente', 'badge-pendiente'],
  respondido: ['Respondido', 'badge-vigente'],
};
const diasSin = (creado) => Math.floor((Date.now() - new Date(creado).getTime()) / 86_400_000);

export default function Reclamos() {
  const rol = useRol();
  const sedes = useSedes();
  const veTodas = useVeTodas();
  const responde = RESPONDEN.includes(rol);

  const [estado, setEstado] = useState('pendiente');   // pendiente | respondido | todos
  const [sede, setSede] = useState('');                 // '' = todas (solo gerente/admin)
  const [filas, setFilas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');

  const [abierto, setAbierto] = useState(null);         // id del reclamo con formulario abierto
  const [respuesta, setRespuesta] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    // El RLS ya limita a la sede del usuario; el filtro de sede es solo para gerente/admin
    let c = supabase.from('reclamos').select('*').order('created_at', { ascending: true }).limit(300);
    if (estado !== 'todos') c = c.eq('estado', estado);
    if (veTodas && sede) c = c.eq('sede', sede);
    const { data, error: e } = await c;
    if (e) setError('No se pudieron cargar los reclamos.');
    else setFilas(data || []);
    setCargando(false);
  }, [estado, sede, veTodas]);

  useEffect(() => { cargar(); }, [cargar]);

  function abrir(id) {
    setAbierto(abierto === id ? null : id);
    setRespuesta('');
    setErrorForm('');
    setOk('');
  }

  async function responder(rc) {
    if (respuesta.trim().length < 10) return setErrorForm('La respuesta debe tener al menos 10 caracteres.');
    setGuardando(true);
    setErrorForm('');
    const { error: e } = await supabase.rpc('responder_reclamo', { p_id: rc.id, p_respuesta: respuesta.trim() });
    setGuardando(false);
    if (e) return setErrorForm(e.code === '42501' ? 'Tu rol no puede responder reclamos.' : e.message);
    setOk(`Reclamo ${rc.codigo} respondido.`);
    setAbierto(null);
    cargar();
  }

  const atrasados = filas.filter((x) => x.estado === 'pendiente' && diasSin(x.created_at) > DIAS_ALERTA).length;

  return (
    <div className="pagina pagina-ancha">
      <div className="cabecera-pagina">
        <div>
          <h1>Libro de Reclamaciones</h1>
          <p className="suave">
            Reclamos y quejas registrados por los clientes. El plazo de respuesta es de 15 días hábiles;
            los que pasan de {DIAS_ALERTA} días sin respuesta se resaltan.
          </p>
        </div>
      </div>

      {ok && <div className="alerta alerta-ok">{ok}</div>}
      {atrasados > 0 && (
        <div className="alerta alerta-aviso" role="status">
          {atrasados} {atrasados === 1 ? 'reclamo lleva' : 'reclamos llevan'} más de {DIAS_ALERTA} días sin respuesta.
        </div>
      )}

      <div className="barra-filtros">
        <div className="segmentado" role="group" aria-label="Estado del reclamo">
          {[['pendiente', 'Pendientes'], ['respondido', 'Respondidos'], ['todos', 'Todos']].map(([v, t]) => (
            <button key={v} type="button" className={estado === v ? 'activo' : ''} onClick={() => setEstado(v)}>{t}</button>
          ))}
        </div>
        {veTodas && <SelectorSede valor={sede} onChange={setSede} />}
      </div>

      {error && <div className="alerta alerta-error" role="alert">{error}</div>}

      <div className="tabla-wrap">
        <table className="tabla">
          <thead>
            <tr>
              <th>Código</th><th>Cliente</th><th>Sede</th><th>Tipo</th><th>Detalle y pedido</th><th>Estado</th><th></th>
            </tr>
          </thead>
          <tbody>
            {cargando && <tr><td colSpan="7" className="tabla-vacia">Cargando…</td></tr>}
            {!cargando && filas.length === 0 && (
              <tr><td colSpan="7" className="tabla-vacia">No hay reclamos.</td></tr>
            )}
            {!cargando && filas.map((rc) => {
              const [texto, clase] = ESTADO[rc.estado] || [rc.estado, ''];
              const dias = diasSin(rc.created_at);
              const atrasado = rc.estado === 'pendiente' && dias > DIAS_ALERTA;
              return (
                <Fragment key={rc.id}>
                  <tr className={atrasado ? 'fila-atrasada' : ''}>
                    <td>
                      <strong>{rc.codigo}</strong>
                      <div className="suave chico">{fechaHora(rc.created_at)}</div>
                    </td>
                    <td>
                      <strong>{rc.cliente_nombre}</strong>
                      <div className="suave chico">{rc.cliente_tipo_doc} {rc.cliente_documento}</div>
                      <div className="suave chico">{rc.cliente_telefono} · {rc.cliente_email}</div>
                    </td>
                    <td>{nombreSede(sedes, rc.sede)}</td>
                    <td style={{ textTransform: 'capitalize' }}>{rc.tipo}</td>
                    <td style={{ maxWidth: 360 }}>
                      {rc.servicio && <div className="chico suave">{rc.servicio}{rc.monto_reclamado != null ? ` · ${soles(rc.monto_reclamado)}` : ''}</div>}
                      <div className="chico"><strong>Detalle:</strong> {rc.detalle}</div>
                      <div className="chico"><strong>Pide:</strong> {rc.pedido}</div>
                      {rc.respuesta && <div className="chico"><strong>Respuesta:</strong> “{rc.respuesta}”</div>}
                    </td>
                    <td>
                      <span className={`badge ${clase}`}>{texto}</span>
                      {rc.estado === 'pendiente' && (
                        <div className={`chico ${atrasado ? 'ayuda-error' : 'suave'}`}>
                          {dias} {dias === 1 ? 'día' : 'días'} sin respuesta
                        </div>
                      )}
                      {rc.estado === 'respondido' && <div className="suave chico">{fechaHora(rc.respondido_at)}</div>}
                    </td>
                    <td className="celda-acciones">
                      {responde && rc.estado === 'pendiente' && (
                        <button className="btn btn-auto btn-chico" onClick={() => abrir(rc.id)}>Responder</button>
                      )}
                    </td>
                  </tr>
                  {abierto === rc.id && (
                    <tr className="fila-form">
                      <td colSpan="7">
                        <div className="campo">
                          <label htmlFor={`resp${rc.id}`}>Respuesta al cliente</label>
                          <textarea id={`resp${rc.id}`} rows={4} maxLength={2000} value={respuesta}
                            onChange={(e) => setRespuesta(e.target.value)} />
                        </div>
                        {errorForm && <div className="alerta alerta-error" role="alert">{errorForm}</div>}
                        <div className="acciones" style={{ marginTop: '.5rem' }}>
                          <button className="btn btn-auto btn-chico" disabled={guardando} onClick={() => responder(rc)}>
                            {guardando ? 'Guardando…' : 'Enviar respuesta'}
                          </button>
                          <button className="btn btn-sec btn-auto btn-chico" onClick={() => setAbierto(null)}>Cancelar</button>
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
    </div>
  );
}