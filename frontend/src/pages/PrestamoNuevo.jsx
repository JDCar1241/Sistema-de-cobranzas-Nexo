import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { soles, fecha, hoyLima, pct, tceaDeMensual, estadoTexto } from '../lib/fmt';
import { useConfirmar } from '../components/Confirmar.jsx';
import { useSedes, nombreSede } from '../lib/sedes';
import { consultarRuc } from '../lib/api';

const redondear = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

export default function PrestamoNuevo() {
  const location = useLocation();
  const navigate = useNavigate();
  const clienteInicial = location.state?.clienteId;
  // Paso 1 del contrato: se imprimió (o descargó) con estas condiciones; si cambian, hay que volver a imprimir
  const [impreso, setImpreso] = useState('');

  const [config, setConfig] = useState({ tasa: 30, tope: 10000 });
  const [q, setQ] = useState('');
  const [resultados, setResultados] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const [cliente, setCliente] = useState(null);
  const [activo, setActivo] = useState(0);
  const [atrasos, setAtrasos] = useState([]);   // préstamos del cliente vencidos o en cobranza judicial
  // Empresa: se vuelve a consultar SUNAT en cada préstamo (pudo darse de baja después de registrarse)
  // { ruc, estado: 'buscando' | 'ok' | 'baja' | 'error', sunat, condicion, msg }
  const [empresaSunat, setEmpresaSunat] = useState(null);

  const [monto, setMonto] = useState('');
  const [plazo, setPlazo] = useState('');
  const [fechaIni, setFechaIni] = useState(hoyLima());
  const [motivo, setMotivo] = useState('');

  // Vista previa calculada por la base (la misma función que guarda el préstamo)
  const [plan, setPlan] = useState(null);
  const [calculando, setCalculando] = useState(false);

  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [confirmar, dialogo] = useConfirmar();
  const sedes = useSedes();
  const [solicitado, setSolicitado] = useState(null);
  // true si la base rechazó el préstamo por el límite diario (p. ej. otro préstamo se registró antes)
  const [forzarSolicitud, setForzarSolicitud] = useState(false);

  // Límite diario del asesor: { aplica, limite, otorgado, disponible }
  // (aplica = false para el administrador, que no tiene este límite)
  const [cupoDia, setCupoDia] = useState(null);
  // Efectivo en la caja de la sede del asesor (54); el administrador ve varias y no se muestra
  const [caja, setCaja] = useState(null);
  const [cajaCerrada, setCajaCerrada] = useState(false);   // 55: sin caja abierta no se entrega

  async function cargarCupoDia() {
    const { data, error: eCupo } = await supabase.rpc('consultar_cupo_diario');
    const f = Array.isArray(data) ? data[0] : data;
    if (eCupo || !f) { setCupoDia(null); return; }
    setCupoDia({
      aplica: !!f.aplica,
      limite: Number(f.limite),
      otorgado: Number(f.otorgado_hoy),
      disponible: Number(f.disponible_hoy),
    });
  }

  useEffect(() => {
    supabase.from('configuracion').select('clave, valor').then(({ data }) => {
      if (!data) return;
      const v = Object.fromEntries(data.map((r) => [r.clave, Number(r.valor)]));
      setConfig({ tasa: v.tasa_interes_pct ?? 30, tope: v.tope_capital_cliente ?? 10000 });
    });
    cargarCupoDia();
    supabase.from('v_caja').select('sede, saldo, abierta_at').then(({ data }) => {
      setCaja(data?.length === 1 ? Number(data[0].saldo) : null);
      setCajaCerrada(data?.length === 1 && !data[0].abierta_at);
    });
  }, []);

  async function revisarEmpresa(c) {
    if (c.tipo !== 'juridica' || !c.ruc) { setEmpresaSunat(null); return; }
    setEmpresaSunat({ ruc: c.ruc, estado: 'buscando' });
    try {
      const r = await consultarRuc(c.ruc);
      const d = r?.data ?? r ?? {};
      const sunat = String(d.estado ?? '').toUpperCase();
      const condicion = String(d.condicion ?? '').toUpperCase();
      if (!sunat) throw new Error('SUNAT no devolvió el estado del RUC');
      setEmpresaSunat((e) => (e?.ruc !== c.ruc ? e
        : { ruc: c.ruc, estado: sunat === 'ACTIVO' ? 'ok' : 'baja', sunat, condicion }));
    } catch (err) {
      setEmpresaSunat((e) => (e?.ruc !== c.ruc ? e
        : { ruc: c.ruc, estado: 'error', msg: err.message || 'No se pudo consultar SUNAT' }));
    }
  }

  async function elegir(c) {
    setCliente(c);
    setResultados([]);
    setQ('');
    setError('');
    setAtrasos([]);
    setEmpresaSunat(null);
    setActivo(0);
    // Cliente de otra sede: el préstamo se otorga en su sede (57_prestar_solo_en_su_sede.sql)
    if (c.otra_sede) return;
    revisarEmpresa(c);
    const { data } = await supabase
      .from('prestamos').select('monto_capital')
      .eq('cliente_id', c.id).eq('estado', 'activo');
    setActivo((data || []).reduce((s, p) => s + Number(p.monto_capital), 0));
    // Préstamos vencidos o en cobranza judicial: con alguno no se le presta (la base también lo impide)
    const { data: conAtraso } = await supabase
      .from('v_prestamos').select('id, codigo, estado_actual')
      .eq('cliente_id', c.id).in('estado_actual', ['vencido', 'extrajudicial'])
      .order('codigo');
    setAtrasos(conAtraso || []);
  }

  useEffect(() => {
    if (!clienteInicial) return;
    supabase.from('clientes').select('id, tipo, dni, ruc, nombre_mostrar')
      .eq('id', clienteInicial).single()
      .then(({ data }) => { if (data) elegir(data); });
    // solo al llegar con un cliente elegido (desde Registrar cliente)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clienteInicial]);

  useEffect(() => {
    const texto = q.replace(/[%*,()]/g, ' ').trim();
    if (texto.length < 2) { setResultados([]); return; }
    let cancelado = false;
    const t = setTimeout(async () => {
      setBuscando(true);
      // También clientes de otras sedes, para avisar que el préstamo se otorga en su sede (57)
      const [{ data }, { data: otras }] = await Promise.all([
        supabase.from('clientes')
          .select('id, tipo, dni, ruc, nombre_mostrar')
          .or(`dni.ilike.*${texto}*,ruc.ilike.*${texto}*,nombre_mostrar.ilike.*${texto}*`)
          .order('nombre_mostrar')
          .limit(8),
        supabase.rpc('buscar_clientes_otras_sedes', { p_texto: texto }),
      ]);
      const deOtras = new Map((otras || []).map((c) => [c.id, c.sede]));
      const todos = [
        ...(data || []).filter((c) => !deOtras.has(c.id)),
        ...(otras || []).map((c) => ({ ...c, otra_sede: c.sede })),
      ].slice(0, 12);
      if (!cancelado) { setResultados(todos); setBuscando(false); }
    }, 300);
    return () => { cancelado = true; clearTimeout(t); };
  }, [q]);

  const disponible = Math.max(config.tope - activo, 0);
  const montoNum = Number(monto);
  const plazoNum = Number(plazo);
  const condicionesValidas =
    montoNum > 0 && redondear(montoNum) === montoNum
    && Number.isInteger(plazoNum) && plazoNum >= 1 && plazoNum <= 60 && !!fechaIni;
  const empresaOk = !empresaSunat || empresaSunat.estado === 'ok';   // persona natural: no aplica
  const otraSede = !!cliente?.otra_sede;   // no se le presta desde aquí (57)
  const datosValidos = !!cliente && !otraSede && condicionesValidas && atrasos.length === 0 && empresaOk;
  // El contrato impreso vale para estas condiciones exactas
  const claveContrato = datosValidos ? `${cliente.id}|${montoNum}|${plazoNum}|${fechaIni}` : '';
  const urlContrato = (pdf) => `/prestamos/contrato-previo?${new URLSearchParams({
    cliente: cliente.id, monto: String(montoNum), plazo: String(plazoNum), fecha: fechaIni, ...(pdf ? { pdf: '1' } : {}),
  })}`;
  function abrirContrato(pdf) {
    if (!datosValidos) return;
    window.open(urlContrato(pdf), '_blank', 'noopener');
    setImpreso(claveContrato);
    setError('');
  }
  const excede = cliente && montoNum > disponible;

  // Límite diario y tope del cliente: si el asesor los supera, el préstamo se
  // envía como solicitud al gerente. El administrador puede autorizarlo él mismo.
  const hayCupoDia = !!cupoDia?.aplica;                 // true para asesor y recepción
  const superaDia = hayCupoDia && montoNum > cupoDia.disponible;
  const superaTope = !!excede && montoNum > 0;
  const excedeDia = hayCupoDia && (forzarSolicitud || superaDia || superaTope);   // va como solicitud
  const pctUsado = hayCupoDia && cupoDia.limite > 0
    ? Math.min(100, (cupoDia.otorgado / cupoDia.limite) * 100)
    : 0;
  const colorBarra = pctUsado >= 100 ? 'var(--error)' : pctUsado >= 80 ? 'var(--aviso)' : 'var(--ok)';

  // Vista previa del cronograma (con espera para no consultar en cada tecla)
  useEffect(() => {
    if (!condicionesValidas) { setPlan(null); return; }
    let cancelado = false;
    setCalculando(true);
    const t = setTimeout(async () => {
      const { data, error: e } = await supabase.rpc('simular_prestamo', {
        p_monto: montoNum, p_plazo: plazoNum, p_fecha: fechaIni,
      });
      if (cancelado) return;
      setCalculando(false);
      if (e || !data) { setPlan(null); return; }
      const total = redondear(data.reduce((s, c) => s + Number(c.monto), 0));
      setPlan({ cuotas: data, total, interes: redondear(total - montoNum) });
    }, 300);
    return () => { cancelado = true; clearTimeout(t); };
  }, [condicionesValidas, montoNum, plazoNum, fechaIni]);

  function validar() {
    if (!cliente) return 'Elige un cliente.';
    if (otraSede) return `Este cliente es de la sede ${nombreSede(sedes, cliente.otra_sede)}: el préstamo se otorga allí.`;
    if (!(montoNum > 0)) return 'El monto debe ser mayor que cero.';
    if (redondear(montoNum) !== montoNum) return 'El monto admite hasta 2 decimales.';
    if (!Number.isInteger(plazoNum) || plazoNum < 1 || plazoNum > 60)
      return 'El número de cuotas debe ser un entero de 1 a 60.';
    if (atrasos.length > 0) return 'El cliente tiene préstamos con atraso: debe ponerse al día antes de recibir otro.';
    if (empresaSunat?.estado === 'buscando') return 'Espera la consulta del RUC en SUNAT.';
    if (empresaSunat?.estado === 'baja') return `La empresa está ${empresaSunat.sunat} en SUNAT: no se le puede prestar.`;
    if (empresaSunat?.estado === 'error') return 'No se pudo confirmar en SUNAT que la empresa esté activa: vuelve a consultar.';
    if (!fechaIni) return 'Indica la fecha de otorgamiento.';
    if (excedeDia && !motivo.trim()) return 'Explica al gerente el motivo de la solicitud.';
    return '';
  }

  async function guardar(e) {
    e.preventDefault();
    setError('');
    const problema = validar();
    if (problema) return setError(problema);

    // Un préstamo registrado no se puede borrar: se confirma con el resumen a la vista
    const detalle = [
      ['Cliente', cliente.nombre_mostrar],
      ['Monto', soles(montoNum)],
      ['Cuotas', String(plazoNum)],
      ...(plan ? [['Cuota', soles(plan.cuotas[0]?.monto)], ['Total a pagar', soles(plan.total)]] : []),
    ];
    if (!excedeDia && impreso !== claveContrato) return setError('Primero imprime el contrato y que el cliente lo firme (paso 1).');
    const seguro = await confirmar(excedeDia
      ? {
          titulo: '¿Enviar la solicitud al gerente?',
          mensaje: 'El préstamo se registrará solo si el gerente la aprueba.',
          detalle,
          accion: 'Enviar solicitud',
        }
      : {
          titulo: '¿El cliente firmó el contrato?',
          mensaje: <>Se registrará el préstamo de <strong>{cliente.nombre_mostrar}</strong> como <strong>Vigente</strong> y
            se entregarán <strong>{soles(montoNum)}</strong> al cliente.</>,
          detalle,
          nota: 'Después ya no se puede deshacer.',
          accion: `Sí, registrar y entregar ${soles(montoNum)}`,
          cancelar: 'No, volver',
        });
    if (!seguro) return;

    setGuardando(true);

    if (excedeDia) {
      const { data: solicitudId, error: eSol } = await supabase.rpc('solicitar_prestamo', {
        p_cliente_id: cliente.id,
        p_monto: montoNum,
        p_plazo: plazoNum,
        p_motivo: motivo.trim(),
      });
      setGuardando(false);
      if (eSol) return setError(eSol.code === '42501' ? 'No tienes permiso para enviar esta solicitud.' : eSol.message);
      setSolicitado({ id: solicitudId, cliente, monto: montoNum, plazo: plazoNum });
      return;
    }

    const { data, error: eRpc } = await supabase.rpc('crear_prestamo', {
      p_cliente_id: cliente.id,
      p_monto: montoNum,
      p_fecha: fechaIni,
      p_plazo: plazoNum,
    });
    setGuardando(false);

    if (eRpc) {
      await cargarCupoDia(); // por si el cupo cambió mientras se llenaba el formulario
      if (eRpc.hint === 'LIMITE_DIARIO' || eRpc.hint === 'TOPE_CLIENTE') {
        setForzarSolicitud(true);
        return setError(`${eRpc.message} Escribe el motivo y envía la solicitud.`);
      }
      return setError(
        eRpc.code === '42501' ? 'Tu rol no tiene permiso para registrar préstamos.' : eRpc.message
      );
    }
    // Listo: se abre el préstamo con su cronograma, contrato y pagos
    navigate(`/prestamos/${data}`, { state: { registrado: montoNum } });
  }

  function otro() {
    setCliente(null); setActivo(0); setEmpresaSunat(null); setMonto(''); setPlazo(''); setMotivo('');
    setFechaIni(hoyLima()); setError(''); setImpreso(''); setSolicitado(null); setForzarSolicitud(false);
  }

  if (solicitado) {
    return (
      <div className="pagina">
        <div className="exito">
          <div className="exito-icono" aria-hidden="true">✓</div>
          <h1>Solicitud enviada al gerente</h1>
          <p className="suave">
            El préstamo de {soles(solicitado.monto)} en {solicitado.plazo} {solicitado.plazo === 1 ? 'cuota' : 'cuotas'} para{' '}
            <strong>{solicitado.cliente.nombre_mostrar}</strong> se registrará automáticamente cuando el gerente lo apruebe,
            con fecha del día de la aprobación.
          </p>
          <div className="exito-acciones">
            <Link className="btn btn-auto" to="/solicitudes">Ver mis solicitudes</Link>
            <button className="btn btn-sec btn-auto" onClick={otro}>Registrar otro préstamo</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pagina">
      {dialogo}
      <div className="cabecera-pagina">
        <div>
          <h1>Registrar préstamo</h1>
          <p className="suave">
            Tasa {pct(config.tasa)} mensual (TCEA {pct(tceaDeMensual(config.tasa))}), cuota fija cada 30 días.
            Tope de {soles(config.tope)} por cliente.
          </p>
        </div>
      </div>

      {/* Límite diario: solo se muestra a quienes lo tienen (asesores y recepción) */}
      {hayCupoDia && (
        <div className="tarjeta" style={{ marginBottom: 16 }} aria-live="polite">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <span className="suave chico">Tu cupo para prestar hoy</span>
              <div style={{ fontSize: '1.75rem', fontWeight: 700, lineHeight: 1.2 }}>
                {soles(cupoDia.disponible)}
              </div>
            </div>
            <span className="suave chico">
              Otorgado hoy {soles(cupoDia.otorgado)} de {soles(cupoDia.limite)}
            </span>
          </div>

          <div
            role="progressbar"
            aria-label="Límite diario utilizado"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pctUsado)}
            style={{ height: 8, borderRadius: 4, background: 'var(--superficie-2)', boxShadow: 'var(--hundido)', overflow: 'hidden', marginTop: 12 }}
          >
            <div style={{ width: `${pctUsado}%`, height: '100%', background: colorBarra, transition: 'width .3s' }} />
          </div>

          {superaDia ? (
            <p className="ayuda ayuda-aviso">
              Este préstamo supera tu límite diario: se enviará como solicitud al gerente.
            </p>
          ) : montoNum > 0 ? (
            <p className="ayuda">
              Después de este préstamo te quedarán {soles(cupoDia.disponible - montoNum)} de cupo hoy.
            </p>
          ) : null}
        </div>
      )}

      {caja != null && (
        cajaCerrada ? (
          <div className="alerta alerta-error" role="alert">
            La caja de tu sede está cerrada: ábrela para poder entregar el préstamo.{' '}
            <Link className="enlace-cliente" to="/solicitudes?tab=fondos"><strong>Abrir caja</strong></Link>
          </div>
        ) : montoNum > caja ? (
          <div className="alerta alerta-error" role="alert">
            En la caja de tu sede hay {soles(caja)}: no alcanza para entregar {soles(montoNum)}.{' '}
            <Link className="enlace-cliente" to="/solicitudes?tab=fondos"><strong>Pedir reposición de fondos</strong></Link>
          </div>
        ) : (
          <p className="ayuda" style={{ marginTop: -8, marginBottom: 12 }}>Efectivo en la caja de tu sede: {soles(caja)}</p>
        )
      )}

      <form onSubmit={guardar} noValidate className="tarjeta">
        <section>
          <h2>1. Cliente</h2>
          {!cliente ? (
            <div className="campo">
              <label htmlFor="buscar_cli">Buscar por DNI, RUC o nombre</label>
              <input id="buscar_cli" value={q} autoComplete="off"
                placeholder="Escribe al menos 2 caracteres"
                onChange={(e) => setQ(e.target.value)} />
              {buscando && <p className="ayuda">Buscando…</p>}
              {!buscando && q.trim().length >= 2 && resultados.length === 0 && (
                <p className="ayuda ayuda-aviso">
                  No hay coincidencias. <Link to="/clientes/nuevo">Registrar cliente</Link>
                </p>
              )}
              {resultados.length > 0 && (
                <ul className="lista-resultados">
                  {resultados.map((c) => (
                    <li key={c.id}>
                      <button type="button" onClick={() => elegir(c)}>
                        <strong>{c.nombre_mostrar}</strong>
                        <span className="suave chico">
                          {c.otra_sede && <><span className="badge badge-otra-sede">Sede {nombreSede(sedes, c.otra_sede)}</span>{' '}</>}
                          {c.tipo === 'juridica' ? `RUC ${c.ruc}` : `DNI ${c.dni}`}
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
                <strong>{cliente.nombre_mostrar}</strong>
                <div className="suave chico">
                  {cliente.tipo === 'juridica' ? `RUC ${cliente.ruc}` : `DNI ${cliente.dni}`}
                  {cliente.otra_sede && <>{' '}<span className="badge badge-otra-sede">Cliente de la sede {nombreSede(sedes, cliente.otra_sede)}</span></>}
                </div>
              </div>
              {!otraSede && <div className="cupo">
                <span className="suave chico">Capital activo {soles(activo)}</span>
                <strong>Cupo del cliente {soles(disponible)}</strong>
              </div>}
              <button type="button" className="btn btn-sec btn-auto btn-chico"
                onClick={() => { setCliente(null); setActivo(0); setAtrasos([]); setEmpresaSunat(null); }}>Cambiar</button>
            </div>
          )}
          {otraSede && (
            <div className="alerta alerta-error" role="alert">
              <strong>No se le puede otorgar el préstamo desde tu sede.</strong> Este cliente está registrado en la
              sede {nombreSede(sedes, cliente.otra_sede)}: el préstamo se otorga allí. Desde tu sede solo puedes
              cobrarle sus cuotas, en <Link to="/pagos">Pagos</Link>.
            </div>
          )}
          {cliente && empresaSunat?.estado === 'buscando' && (
            <p className="ayuda">Consultando en SUNAT si la empresa sigue activa…</p>
          )}
          {cliente && empresaSunat?.estado === 'ok' && (
            <p className={`ayuda ${empresaSunat.condicion && empresaSunat.condicion !== 'HABIDO' ? 'txt-error' : 'txt-ok'}`}>
              SUNAT hoy: {empresaSunat.sunat}{empresaSunat.condicion && ` · ${empresaSunat.condicion}`}
              {empresaSunat.condicion && empresaSunat.condicion !== 'HABIDO' && '. Ojo: SUNAT no la ubica en su domicilio fiscal.'}
            </p>
          )}
          {cliente && empresaSunat?.estado === 'baja' && (
            <div className="alerta alerta-error" role="alert">
              <strong>No se le puede otorgar el préstamo.</strong> La empresa figura <strong>{empresaSunat.sunat}</strong> en
              SUNAT (cambió desde que se registró).
            </div>
          )}
          {cliente && empresaSunat?.estado === 'error' && (
            <div className="alerta alerta-error" role="alert">
              No se pudo confirmar en SUNAT que la empresa esté activa ({empresaSunat.msg.replace(/\.$/, '')}).
              A una empresa no se le presta sin verificarla.{' '}
              <button type="button" className="btn-enlace" onClick={() => revisarEmpresa(cliente)}>Volver a consultar</button>
            </div>
          )}
          {cliente && atrasos.length > 0 && (
            <div className="alerta alerta-error" role="alert">
              <strong>No se le puede otorgar otro préstamo.</strong> Tiene préstamos con cuotas vencidas
              o en cobranza judicial:{' '}
              {atrasos.map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ', '}
                  {cliente.otra_sede ? p.codigo : <Link to={`/prestamos/${p.id}`}>{p.codigo}</Link>} ({estadoTexto(p.estado_actual)})
                </span>
              ))}
              . Debe ponerse al día primero.
            </div>
          )}
        </section>

        <section className="bloque">
          <h2>2. Condiciones</h2>
          <div className="grid-3">
            <div className="campo">
              <label htmlFor="monto">Monto (S/)</label>
              <input id="monto" inputMode="decimal" placeholder="0.00" value={monto}
                onChange={(e) => setMonto(e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1'))} />
            </div>
            <div className="campo">
              <label htmlFor="plazo">N.º de cuotas (cada 30 días)</label>
              <input id="plazo" inputMode="numeric" placeholder="1 a 60" value={plazo}
                onChange={(e) => setPlazo(e.target.value.replace(/\D/g, '').slice(0, 2))} />
            </div>
            <div className="campo">
              <label htmlFor="fecha">Fecha de otorgamiento</label>
              <input id="fecha" type="date" value={fechaIni} disabled={excedeDia}
                onChange={(e) => setFechaIni(e.target.value)} />
              {excedeDia && <p className="ayuda">Será la fecha en que el gerente apruebe.</p>}
            </div>
          </div>
          {superaTope && (
            <p className="ayuda ayuda-aviso">
              Supera el cupo disponible del cliente ({soles(disponible)}).{' '}
              {hayCupoDia
                ? 'Se enviará como solicitud al gerente.'
                : 'Como administrador, al registrarlo lo autorizas tú.'}
            </p>
          )}

          {excedeDia && (
            <div className="campo">
              <label htmlFor="motivo">Motivo para el gerente</label>
              <textarea id="motivo" rows="3" value={motivo} onChange={(e) => setMotivo(e.target.value)}
                placeholder="Ej. Cliente recurrente con buen historial; necesita el capital para su campaña." />
            </div>
          )}
        </section>

        {condicionesValidas && (
          <section className="bloque">
            <h2>3. Vista previa del cronograma</h2>
            {!plan ? (
              <p className="suave">{calculando ? 'Calculando…' : 'No se pudo calcular el cronograma.'}</p>
            ) : (
              <>
                <div className="resumen resumen-3">
                  <div className="resumen-item"><span className="suave chico">Capital</span><strong>{soles(montoNum)}</strong></div>
                  <div className="resumen-item"><span className="suave chico">Interés total</span><strong>{soles(plan.interes)}</strong></div>
                  <div className="resumen-item"><span className="suave chico">Total a pagar</span><strong>{soles(plan.total)}</strong></div>
                </div>
                {excedeDia && (
                  <p className="suave chico">Las fechas cambiarán según el día en que el gerente apruebe la solicitud.</p>
                )}
                {/* con muchas cuotas la tabla se desplaza sola: no empuja el botón de registrar */}
                <div className="tabla-wrap tabla-cronograma">
                  <table className="tabla">
                    <thead><tr><th>Cuota</th><th>Vence</th><th>Monto</th></tr></thead>
                    <tbody>
                      {plan.cuotas.map((c) => (
                        <tr key={c.numero}><td>{c.numero}</td><td>{fecha(c.fecha_vencimiento)}</td><td>{soles(c.monto)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}

        {error && <div className="alerta alerta-error" role="alert">{error}</div>}

        {/* fija abajo: siempre a la vista, aunque el cronograma sea largo */}
        {excedeDia ? (
          <div className="acciones acciones-fijas">
            <button className="btn btn-auto" disabled={guardando || !datosValidos}>
              {guardando ? 'Enviando…' : 'Enviar solicitud al gerente'}
            </button>
            <Link className="btn btn-sec btn-auto" to="/prestamos">Cancelar</Link>
          </div>
        ) : (
          <div className="acciones-fijas pasos-contrato">
            <h2>Contrato</h2>
            <div className="paso-contrato">
              <span className="paso-num" aria-hidden="true">1</span>
              <div>
                <strong>Imprimir y firmar</strong>
                <p className="suave chico">
                  {datosValidos
                    ? <>Contrato de {cliente.nombre_mostrar} ({cliente.tipo === 'juridica' ? `RUC ${cliente.ruc}` : `DNI ${cliente.dni}`}) con el cronograma.</>
                    : 'Elige el cliente y completa monto y cuotas.'}
                </p>
                <div className="acciones">
                  <button type="button" className="btn btn-auto" disabled={!datosValidos} onClick={() => abrirContrato(false)}>
                    Imprimir contrato
                  </button>
                  <button type="button" className="btn btn-sec btn-auto" disabled={!datosValidos} onClick={() => abrirContrato(true)}
                    title="Se abre el contrato: en la ventana de impresión elige «Guardar como PDF»">
                    Descargar PDF
                  </button>
                </div>
              </div>
            </div>
            <div className="paso-contrato">
              <span className="paso-num" aria-hidden="true">2</span>
              <div>
                <strong>Confirmar</strong>
                <p className="suave chico">
                  {datosValidos && plan
                    ? <>Al confirmar se registra el préstamo y se entregan {soles(montoNum)} al cliente ({plazoNum} cuota{plazoNum === 1 ? '' : 's'} de {soles(plan.cuotas[0]?.monto)}).</>
                    : 'Cuando el cliente haya firmado el contrato.'}
                </p>
                <div className="acciones">
                  <button className="btn btn-auto" disabled={guardando || !datosValidos || impreso !== claveContrato}
                    title={impreso !== claveContrato ? 'Primero imprime el contrato (paso 1)' : undefined}>
                    {guardando ? 'Registrando…' : 'Contrato firmado'}
                  </button>
                  <button type="button" className="btn btn-sec btn-peligro-sec btn-auto" onClick={() => navigate('/prestamos')}>
                    Cancelar préstamo
                  </button>
                </div>
                {datosValidos && impreso && impreso !== claveContrato && (
                  <p className="ayuda ayuda-aviso">Cambiaron las condiciones: vuelve a imprimir el contrato.</p>
                )}
              </div>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
