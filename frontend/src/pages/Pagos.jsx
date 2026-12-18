import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { api, enviarASunat } from '../lib/api';
import { soles, fecha, hoyLima, METODO, METODOS_CAJA, estadoTexto, numComprobante, TIPO_COMPROBANTE } from '../lib/fmt';
import { useTiempoReal } from '../lib/useTiempoReal';
import { useRol } from '../lib/useRol';
import { useConfirmar } from '../components/Confirmar.jsx';
import { useSedes, nombreSede } from '../lib/sedes';
import ElegirComprobante from '../components/ElegirComprobante.jsx';
import CampoFecha from '../components/CampoFecha.jsx';

// Cierra en Mercado Pago los links que quedaron anulados al pagar (no bloquea la pantalla)
const cerrarLinksAnulados = (prestamoId) =>
  api('/pagos-en-linea/enlaces/cerrar-anulados', { method: 'POST', body: { prestamo_id: prestamoId } }).catch(() => {});

// Yape (celular + código de aprobación, por Mercado Pago) y transferencia (foto del voucher
// leída con IA) se cobran en su propio recuadro por el importe del medio: el pago se
// registra solo, no con "Registrar pago".
const EN_SU_RECUADRO = ['yape', 'transferencia'];
const PAGOS_POR_PAGINA = 10;

// En efectivo, un solo decimal: ya no circulan monedas de 1 céntimo (47).
// Si lo que falta tiene céntimos sueltos (2.16) se cobra 2.10, no 2.20 (51): los 0.06 pasan a la
// cuota siguiente o, si es la última, los asume la empresa (47).
const truncarA10Centimos = (n) => Math.floor(Math.round(Number(n) * 100) / 10) / 10;
const tieneCentimosSueltos = (n) => Math.round(Number(n) * 100) % 10 !== 0;
// importe que se llena solo: en efectivo, vacío si hay que elegir entre los dos montos
const montoPara = (metodo, n) => (metodo === 'efectivo' && tieneCentimosSueltos(n) ? '' : (Math.round(Number(n) * 100) / 100).toFixed(2));

// Comprobante (boleta o factura) de un pago: desde 40 se emite cuando el cliente lo pide, después de pagar
const comprobanteDe = (g) => {
  const cp = Array.isArray(g?.comprobante_pagos) ? g.comprobante_pagos[0] : g?.comprobante_pagos;
  return cp?.comprobantes ?? null;
};

function EnlaceComprobante({ comprobante, boton = false }) {
  if (!comprobante) return <span className="suave chico" title="Este pago aún no tiene comprobante">Sin comprobante</span>;
  return (
    <Link className={boton ? 'btn btn-auto btn-chico' : 'enlace-cliente'} to={`/comprobantes/${comprobante.id}`}>
      {boton ? 'Ver ' : ''}{TIPO_COMPROBANTE[comprobante.tipo]} {numComprobante(comprobante)}
    </Link>
  );
}

// Detalle del pago, igual que en la boleta o factura: el IGV (18 %) va incluido en lo que se abona
// a la cuota (39_igv_toda_la_cuota.sql) y la mora es inafecta (sin IGV)
function DetallePago({ numero, aCuota, mora, dias, partes, montos, quedara }) {
  const valorVenta = Math.round((aCuota / 1.18) * 100) / 100;
  const igv = Math.round((aCuota - valorVenta) * 100) / 100;
  const total = Math.round((aCuota + mora) * 100) / 100;
  return (
    <section className="bloque detalle-pago" aria-labelledby="detalle-pago-titulo">
      <h2 id="detalle-pago-titulo">4. Detalle del pago</h2>
      <table className="detalle-pago-tabla">
        <tbody>
          <tr>
            <th scope="row">Cuota N.º {numero}</th>
            <td>{soles(aCuota)}</td>
          </tr>
          <tr className="detalle-pago-sub">
            <th scope="row">Valor de venta (sin IGV)</th>
            <td>{soles(valorVenta)}</td>
          </tr>
          <tr className="detalle-pago-sub">
            <th scope="row">IGV 18 % (incluido en la cuota)</th>
            <td>{soles(igv)}</td>
          </tr>
          <tr>
            <th scope="row">Mora{dias > 0 ? ` (${dias} día(s), 1 % diario)` : ''} · inafecta, sin IGV</th>
            <td className={mora > 0 ? 'txt-error' : ''}>{soles(mora)}</td>
          </tr>
          <tr className="detalle-pago-total">
            <th scope="row">Total a pagar</th>
            <td>{soles(total)}</td>
          </tr>
          {partes.length > 1 && partes.map((x, i) => (
            <tr className="detalle-pago-sub" key={i}>
              <th scope="row">{METODO[x.metodo]}</th>
              <td>{soles(montos[i] || 0)}</td>
            </tr>
          ))}
          {quedara > 0 && (
            <tr className="detalle-pago-sub">
              <th scope="row">La cuota queda con</th>
              <td>{soles(quedara)}</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="ayuda">
        {partes.length === 1 && <>Medio de pago: <strong>{METODO[partes[0].metodo]}</strong>. </>}
        Lo que paga el cliente cubre primero la mora y el resto va a la cuota.
      </p>
    </section>
  );
}

// Por qué el importe del medio no se puede cobrar en su recuadro (null si se puede)
function problemaImporte(importe, mora, total) {
  if (!(importe > 0)) return 'Ingresa el importe.';
  if (importe > total) return `El importe pasa lo que falta de la cuota (${soles(total)}).`;
  if (importe <= mora) return `El importe debe cubrir más que la mora (${soles(mora)}).`;
  return null;
}

// Cobro con Yape: el cliente da su celular y el código de aprobación de su app Yape
function CobroYape({ prestamo, importe, mora, total, onPagado }) {
  const [celular, setCelular] = useState('');
  const [codigo, setCodigo] = useState('');
  const [verCodigo, setVerCodigo] = useState(false);
  const [cobrando, setCobrando] = useState(false);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');

  // Se propone el celular del cliente (se puede cambiar si yapea desde otro número).
  // Si el préstamo es de otra sede, el teléfono ya viene con el préstamo.
  useEffect(() => {
    if (!prestamo.cliente_id) return;
    const proponer = (telefono) => {
      const tel = String(telefono ?? '').replace(/\D/g, '').slice(-9);
      if (/^9\d{8}$/.test(tel)) setCelular((c) => c || tel);
    };
    if (prestamo.telefono !== undefined) return proponer(prestamo.telefono);
    supabase.from('clientes').select('telefono').eq('id', prestamo.cliente_id).maybeSingle()
      .then(({ data }) => proponer(data?.telefono));
  }, [prestamo.cliente_id, prestamo.telefono]);

  const problema = problemaImporte(importe, mora, total);
  const listo = !problema && /^9\d{8}$/.test(celular) && /^\d{6}$/.test(codigo);

  async function cobrar() {
    if (!listo || cobrando) return;
    setCobrando(true); setError(''); setAviso('');
    try {
      const r = await api('/pagos-en-linea/yape', {
        method: 'POST', body: { prestamo_id: prestamo.id, importe, celular, codigo },
      });
      if (r.estado === 'pagado') {
        onPagado({ importe: r.importe, mora: r.mora, pagoId: r.pago_id, codigo: r.codigo, medio: 'Yape' });
      } else if (r.estado === 'revisar') {
        setError(`Yape cobró ${soles(r.importe)}, pero el pago quedó para revisar: ${r.nota ?? 'no coincide con la cuota'}`);
      } else {
        setAviso(r.mensaje);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setCodigo('');   // el código de aprobación sirve una sola vez
      setVerCodigo(false);
      setCobrando(false);
    }
  }
  const enter = (e) => { if (e.key === 'Enter') { e.preventDefault(); cobrar(); } };

  return (
    <div className="cobro-yape">
      <span className="yape-qr-marca">Cobrar con Yape</span>
      <ol className="qr-pasos chico">
        <li>Pide al cliente que abra su app Yape y entre a <strong>Código de aprobación</strong>.</li>
        <li>Escribe su celular y el código de 6 dígitos que le aparece.</li>
        <li>Pulsa <strong>Cobrar</strong>: el pago se registra al momento, con su comprobante.</li>
      </ol>
      <div className="cobro-yape-campos">
        <div className="campo">
          <label htmlFor="yape-cel">Celular del Yape</label>
          <input id="yape-cel" inputMode="numeric" maxLength={9} value={celular} placeholder="9XXXXXXXX"
            autoComplete="off" onKeyDown={enter} onChange={(e) => setCelular(e.target.value.replace(/\D/g, ''))} />
        </div>
        <div className="campo">
          <label htmlFor="yape-cod">Código de aprobación</label>
          {/* oculto por defecto: no queda a la vista de quien esté cerca de la caja */}
          <div className="campo-doc">
            <input id="yape-cod" type={verCodigo ? 'text' : 'password'} inputMode="numeric" pattern="\d*"
              maxLength={6} value={codigo} placeholder="6 dígitos" autoComplete="one-time-code"
              className="codigo-oculto" onKeyDown={enter}
              onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ''))} />
            <button type="button" className="btn btn-sec btn-auto btn-chico"
              aria-label={verCodigo ? 'Ocultar código' : 'Mostrar código'} aria-controls="yape-cod"
              onClick={() => setVerCodigo((v) => !v)}>{verCodigo ? 'Ocultar' : 'Mostrar'}</button>
          </div>
        </div>
        <button type="button" className="btn btn-auto btn-yape" disabled={!listo || cobrando} onClick={cobrar}>
          {cobrando ? 'Cobrando…' : `Cobrar ${soles(importe || 0)}`}
        </button>
      </div>
      {problema && <p className="ayuda ayuda-aviso">{problema}</p>}
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
      {aviso && <div className="alerta alerta-aviso" role="status">{aviso}</div>}
    </div>
  );
}

// Achica la foto (máx. 1600 px, JPG): sube rápido y la lectura con IA cuesta menos
async function achicarFoto(archivo) {
  const MAX = 1600;
  const img = await createImageBitmap(archivo);
  const k = Math.min(1, MAX / Math.max(img.width, img.height));
  const lienzo = document.createElement('canvas');
  lienzo.width = Math.round(img.width * k);
  lienzo.height = Math.round(img.height * k);
  lienzo.getContext('2d').drawImage(img, 0, 0, lienzo.width, lienzo.height);
  return lienzo.toDataURL('image/jpeg', 0.85);
}

// Cobro por transferencia: N.º de operación + foto del voucher. El backend la lee con IA y,
// si todo coincide (N.º, monto, fecha y beneficiario Préstamos Castillo), el pago se registra al instante
// (33_transferencias_con_voucher.sql).
function CobroTransferencia({ prestamo, importe, mora, total, onPagado }) {
  const [referencia, setReferencia] = useState('');
  const [foto, setFoto] = useState(null);   // data URL JPG
  const [preparando, setPreparando] = useState(false);
  const [validando, setValidando] = useState(false);
  const [error, setError] = useState('');
  const [motivos, setMotivos] = useState([]);
  const entrada = useRef(null);
  const [cuentaEmpresa, setCuentaEmpresa] = useState(null);

  useEffect(() => {
    let vivo = true;
    api('/pagos-en-linea/config').then((c) => { if (vivo) setCuentaEmpresa(c.cuenta_empresa ?? c.cuenta_nexo ?? null); }).catch(() => {});
    return () => { vivo = false; };
  }, []);

  const problema = problemaImporte(importe, mora, total);
  const listo = !problema && referencia.trim().length >= 3 && !!foto;

  async function elegirFoto(e) {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setError(''); setMotivos([]); setPreparando(true);
    try {
      setFoto(await achicarFoto(archivo));
    } catch {
      setError('No se pudo abrir la foto. Toma otra en JPG o PNG.');
    } finally {
      setPreparando(false);
    }
  }

  async function validar() {
    if (!listo || validando) return;
    setValidando(true); setError(''); setMotivos([]);
    try {
      const r = await api('/pagos-en-linea/transferencia', {
        method: 'POST',
        body: {
          prestamo_id: prestamo.id, importe, referencia: referencia.trim(),
          imagen: foto, media_type: 'image/jpeg',
        },
      });
      if (r.estado === 'pagado') {
        setReferencia(''); setFoto(null);
        onPagado({ importe: r.importe, mora: r.mora, pagoId: r.pago_id, codigo: r.codigo, medio: 'transferencia' });
      } else {
        setMotivos(r.motivos || ['El voucher no coincide.']);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setValidando(false);
    }
  }

  return (
    <div className="cobro-transferencia">
      <span className="transferencia-marca">Cobrar transferencia</span>
      {cuentaEmpresa && (
        <dl className="cuenta-empresa">
          <div><dt>Titular</dt><dd>{cuentaEmpresa.titular}</dd></div>
          {cuentaEmpresa.banco && <div><dt>Banco</dt><dd>{cuentaEmpresa.banco}</dd></div>}
          {cuentaEmpresa.cuenta && <div><dt>N.º de cuenta</dt><dd>{cuentaEmpresa.cuenta}</dd></div>}
          {cuentaEmpresa.cci && <div><dt>CCI</dt><dd>{cuentaEmpresa.cci}</dd></div>}
        </dl>
      )}
      <ol className="qr-pasos chico">
        <li>Pide al cliente el voucher de su transferencia o depósito (app del banco, agente, Yape o Plin).</li>
        <li>Escribe el N.º de operación y toma una foto del voucher donde se lean el monto, la fecha y el beneficiario.</li>
        <li>Pulsa <strong>Validar y cobrar</strong>: si todo coincide, el pago se registra al momento.</li>
      </ol>
      <div className="cobro-yape-campos">
        <div className="campo">
          <label htmlFor="tr-ref">N.º de operación</label>
          <input id="tr-ref" value={referencia} maxLength={40} autoComplete="off" placeholder="Ej. 00123456"
            onChange={(e) => setReferencia(e.target.value)} />
        </div>
        <div className="campo">
          <span className="etiqueta-campo">Foto del voucher</span>
          <input ref={entrada} type="file" accept="image/*" capture="environment" hidden onChange={elegirFoto} />
          <button type="button" className="btn btn-sec btn-auto" disabled={preparando || validando}
            onClick={() => entrada.current?.click()}>
            {preparando ? 'Preparando…' : foto ? 'Cambiar foto' : 'Tomar o subir foto'}
          </button>
        </div>
        <button type="button" className="btn btn-auto btn-transferencia" disabled={!listo || validando} onClick={validar}>
          {validando ? 'Leyendo el voucher…' : `Validar y cobrar ${soles(importe || 0)}`}
        </button>
      </div>
      {foto && <img className="voucher-miniatura" src={foto} alt="Foto del voucher" />}
      {problema && <p className="ayuda ayuda-aviso">{problema}</p>}
      {motivos.length > 0 && (
        <div className="alerta alerta-error" role="alert">
          <strong>El voucher no coincide, el pago no se registró:</strong>
          <ul className="lista-motivos">{motivos.map((m) => <li key={m}>{m}</li>)}</ul>
          Díselo al cliente. Si fue un error al escribir, corrige el N.º o toma otra foto.
        </div>
      )}
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
      <p className="ayuda">La foto la lee una IA y queda guardada como respaldo. El dinero se confirma después con el extracto del banco.</p>
    </div>
  );
}

export default function Pagos() {
  const location = useLocation();
  const prestamoInicial = location.state?.prestamoId;

  const [q, setQ] = useState('');
  const [resultados, setResultados] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const [prestamo, setPrestamo] = useState(null);
  const [confirmar, dialogo] = useConfirmar();
  const sedes = useSedes();
  const [cuotas, setCuotas] = useState([]);

  const [fechaPago, setFechaPago] = useState(hoyLima());
  // Uno o varios medios en la misma operación: [{ metodo, importe, referencia }]
  const [partes, setPartes] = useState([{ metodo: 'efectivo', importe: '', referencia: '' }]);
  // Comprobante: la empresa (RUC 20) siempre factura (56); la persona, boleta o factura con RUC 10 (ElegirComprobante)
  const cuotaDelFormulario = useRef(null);   // el formulario se reinicia solo si cambia la cuota a pagar
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [hecho, setHecho] = useState(null);
  const [qrPagado, setQrPagado] = useState(null);   // pago recibido por el QR: { importe, mora, pagoId, codigo }
  const esAdmin = useRol() === 'administrador';   // solo el administrador registra pagos con fecha pasada
  const [abonoMinPct, setAbonoMinPct] = useState(0);   // 0 = cualquier abono detiene la mora (29)
  useEffect(() => {
    supabase.from('configuracion').select('valor').eq('clave', 'abono_minimo_pct').maybeSingle()
      .then(({ data }) => { if (data?.valor != null) setAbonoMinPct(Number(data.valor)); });
  }, []);
  const [recientes, setRecientes] = useState([]);
  const [paginaPagos, setPaginaPagos] = useState(0);
  const [totalPagos, setTotalPagos] = useState(0);

  const [cobro, setCobro] = useState({ mora: 0, dias: 0 });   // mora de la cuota a la fecha de pago
  const importeAuto = useRef('');   // último importe que se llenó solo (si el usuario no lo cambió, se actualiza)

  // Últimos pagos, de 10 en 10, con su comprobante (31_comprobantes.sql)
  const cargarRecientes = useCallback(async () => {
    const desde = paginaPagos * PAGOS_POR_PAGINA;
    for (const extra of [', comprobante_pagos(comprobantes(id, tipo, serie, numero))', '']) {
      const { data, count } = await supabase
        .from('pagos')
        .select(`id, codigo, importe, fecha_pago, metodo, es_adelanto, mora, prestamos(codigo, clientes(nombre_mostrar, tipo, ruc)), cuotas(numero)${extra}`,
          { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(desde, desde + PAGOS_POR_PAGINA - 1);
      if (data) {
        setRecientes(data);
        setTotalPagos(count ?? data.length);
        return;
      }
    }
    setRecientes([]);
  }, [paginaPagos]);

  const cargarPrestamo = useCallback(async (id) => {
    let { data: p } = await supabase
      .from('v_prestamos')
      .select('id, codigo, cliente, cliente_id, saldo_pendiente, total_a_pagar, estado_actual, fecha_otorgamiento')
      .eq('id', id).maybeSingle();
    let cs; let ultimo;
    if (p) {
      const [{ data: q }, { data: ult }, { data: cli }] = await Promise.all([
        supabase.from('cuotas').select('*').eq('prestamo_id', id).order('numero'),
        supabase.from('pagos').select('fecha_pago').eq('prestamo_id', id)
          .order('fecha_pago', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('clientes').select('tipo, ruc').eq('id', p.cliente_id).maybeSingle(),
      ]);
      cs = q; ultimo = ult?.fecha_pago;
      p.es_empresa = cli?.tipo === 'juridica';
      p.tiene_ruc = !!cli?.ruc;
      p.ruc = cli?.ruc ?? '';
    } else {
      // Préstamo de otra sede: solo lo necesario para cobrarlo (32_cobro_en_otras_sedes.sql)
      const { data: r } = await supabase.rpc('prestamo_para_cobro', { p_prestamo_id: id });
      if (r) {
        const { cuotas: q, ultimo_pago, ...resto } = r;
        p = { ...resto, otra_sede: r.sede };
        cs = q; ultimo = ultimo_pago;
      }
    }
    // el pago no puede tener fecha anterior al préstamo ni al último pago
    if (p) p.fecha_minima = [p.fecha_otorgamiento, ultimo].filter(Boolean).sort().pop();
    const pend = (cs || []).find((c) => Number(c.saldo) > 0);
    setPrestamo(p);
    setCuotas(cs || []);
    // Si llega un cambio en tiempo real de otra caja, no se borra lo que se está escribiendo
    const clave = pend ? `${pend.id}:${pend.saldo}` : null;
    if (cuotaDelFormulario.current !== clave) {
      cuotaDelFormulario.current = clave;
      const inicial = pend ? montoPara('efectivo', pend.saldo) : '';
      importeAuto.current = inicial;
      setPartes([{ metodo: 'efectivo', importe: inicial, referencia: '' }]);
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
      // También préstamos de otras sedes: el cliente puede pagar en cualquier sede (32_cobro_en_otras_sedes.sql)
      const [{ data }, { data: otras }] = await Promise.all([
        supabase.from('v_prestamos')
          .select('id, codigo, cliente, saldo_pendiente, estado_actual')
          .neq('estado_actual', 'cancelado')
          .or(`codigo.ilike.*${texto}*,cliente.ilike.*${texto}*`)
          .order('codigo').limit(8),
        supabase.rpc('buscar_prestamos_otras_sedes', { p_texto: texto }),
      ]);
      const deOtras = (otras || []).filter((p) => p.estado_actual !== 'cancelado');
      const sedeDe = new Map(deOtras.map((p) => [p.id, p.sede]));
      const propios = (data || []).filter((p) => !sedeDe.has(p.id));
      const todos = [...propios, ...deOtras.map((p) => ({ ...p, otra_sede: sedeDe.get(p.id) }))].slice(0, 10);
      if (!cancelado) { setResultados(todos); setBuscando(false); }
    }, 300);
    return () => { cancelado = true; clearTimeout(t); };
  }, [q]);

  const hoy = hoyLima();
  const pendiente = cuotas.find((c) => Number(c.saldo) > 0);
  const saldoCuota = pendiente ? Number(pendiente.saldo) : 0;
  const vencida = pendiente && pendiente.fecha_vencimiento < hoy;
  const mora = Number(cobro.mora) || 0;
  const totalCuota = Math.round((saldoCuota + mora) * 100) / 100;   // lo que se cobra: cuota + mora
  const montos = partes.map((x) => Math.round(Number(x.importe) * 100) / 100);
  const suma = Math.round(montos.reduce((a, b) => a + (b || 0), 0) * 100) / 100;
  // lo recibido cubre primero la mora; el resto va a la cuota
  const aCuota = Math.max(0, Math.round((suma - mora) * 100) / 100);
  const quedara = Math.round((saldoCuota - aCuota) * 100) / 100;
  // Pago menor o igual a la mora: todo va a la mora y la cuota queda igual (61)
  const soloMora = mora > 0 && suma > 0 && suma <= mora;
  const moraQueda = Math.max(0, Math.round((mora - suma) * 100) / 100);
  // Un abono menor al mínimo se acepta, pero no detiene la mora ni cuenta para extrajudicial
  const minimoAbono = pendiente ? Math.round(Number(pendiente.monto) * abonoMinPct) / 100 : 0;
  const abonoChico = !!vencida && quedara > 0 && aCuota > 0 && aCuota < minimoAbono;
  const conQr = partes.some((x) => EN_SU_RECUADRO.includes(x.metodo));
  // Con efectivo, si faltan menos de S/ 0.10 la cuota se da por pagada: los céntimos pasan a la
  // siguiente cuota o, si es la última, los asume la empresa (47 y 51_redondeo_a_favor_del_cliente.sql)
  const conEfectivo = partes.some((x) => x.metodo === 'efectivo');
  const esUltima = !!pendiente && !cuotas.some((c) => c.numero > pendiente.numero);
  const redondeo = conEfectivo && quedara > 0 && quedara < 0.1 ? quedara : 0;
  const textoRedondeo = redondeo > 0
    ? (esUltima
      ? `Faltan ${soles(redondeo)} en céntimos: como es la última cuota, la empresa los asume y la cuota queda pagada.`
      : `Faltan ${soles(redondeo)} en céntimos: la cuota queda pagada y esos céntimos pasan a la cuota ${pendiente.numero + 1}.`)
    : '';
  // El monto en efectivo para un medio cuando lo que le toca cubrir tiene céntimos sueltos
  function opcionesEfectivo(i) {
    const otros = Math.round(montos.reduce((a, b, k) => a + (k === i ? 0 : (b || 0)), 0) * 100) / 100;
    const falta = Math.round((totalCuota - otros) * 100) / 100;
    if (!(falta > 0) || !tieneCentimosSueltos(falta)) return null;
    return { abajo: truncarA10Centimos(falta), falta };
  }

  // Mora de la cuota a la fecha de pago elegida (la calcula la base: 1 % diario compuesto sobre lo que falta (45),
  // con pausa tras amortizar hasta el siguiente vencimiento; 24 y 45_mora_compuesta.sql)
  const idPendiente = pendiente?.id;
  useEffect(() => {
    if (!idPendiente || !fechaPago) { setCobro({ mora: 0, dias: 0 }); return; }
    let cancelado = false;
    supabase.rpc('mora_de_cuota', { p_cuota_id: idPendiente, p_fecha: fechaPago }).then(({ data, error: e }) => {
      if (cancelado) return;
      // sin 20_mora_y_extrajudicial.sql la función no existe: sin mora
      const nuevo = e || !data ? { mora: 0, dias: 0 } : { mora: Number(data.mora), dias: Number(data.dias_mora ?? data.dias_atraso) };
      setCobro(nuevo);
      // si el importe se llenó solo y nadie lo cambió, se actualiza con la mora
      setPartes((ps) => {
        if (ps.length !== 1 || ps[0].importe !== importeAuto.current) return ps;
        const total = montoPara(ps[0].metodo, saldoCuota + nuevo.mora);
        importeAuto.current = total;
        return [{ ...ps[0], importe: total }];
      });
    });
    return () => { cancelado = true; };
  }, [idPendiente, saldoCuota, fechaPago]);

  function cambiarParte(i, campo, valor) {
    setPartes((ps) => ps.map((x, k) => {
      if (k !== i) return x;
      // al pasar a efectivo, el importe se queda con un solo decimal
      if (campo === 'metodo' && valor === 'efectivo' && x.importe !== '' && tieneCentimosSueltos(x.importe)) {
        return { ...x, metodo: valor, importe: '' };   // el cliente elige uno de los dos montos
      }
      return { ...x, [campo]: valor };
    }));
  }
  function agregarMedio() {
    // el nuevo medio empieza con lo que falta; si ya se cubría todo, el último se reparte a la mitad
    setPartes((ps) => {
      const resto = Math.round((totalCuota - suma) * 100) / 100;
      if (resto > 0) return [...ps, { metodo: 'efectivo', importe: montoPara('efectivo', resto), referencia: '' }];
      const ult = montos[ps.length - 1] || 0;
      const mitad = Math.round(ult * 50) / 100;
      return [...ps.slice(0, -1), { ...ps[ps.length - 1], importe: (ult - mitad).toFixed(2) },
        { metodo: 'efectivo', importe: mitad.toFixed(2), referencia: '' }];
    });
  }

  function elegir(p) {
    setQ(''); setResultados([]); setHecho(null); setError(''); setQrPagado(null);
    cargarPrestamo(p.id);
  }

  // Cobro en su recuadro (Yape o transferencia con voucher) ya registrado
  async function alCobrar(info) {
    setQrPagado(info); setHecho(null); setError('');
    // su boleta o factura, para mostrar el botón de verla
    if (info.pagoId) {
      supabase.from('comprobante_pagos').select('comprobantes(id, tipo, serie, numero)').eq('pago_id', info.pagoId).maybeSingle()
        .then(({ data }) => {
          if (data?.comprobantes?.id) enviarASunat(data.comprobantes.id).catch(() => {});   // a SUNAT (Nubefact)
          setQrPagado((q) => (q && q.pagoId === info.pagoId ? { ...q, comprobante: data?.comprobantes ?? null, buscado: true } : q));
        });
    }
    cargarPrestamo(prestamo.id); cargarRecientes();
  }

  async function guardar(e) {
    e.preventDefault();
    setError('');
    if (!pendiente) return setError('Este préstamo no tiene cuotas pendientes.');
    if (!fechaPago || fechaPago > hoy) return setError('La fecha de pago no puede ser futura.');
    if (conQr) {
      return setError('Yape y transferencia se cobran en su propio recuadro y se registran solos. Luego registra aquí los demás medios.');
    }
    for (const i of partes.keys()) {
      const etiqueta = partes.length > 1 ? ` (medio ${i + 1})` : '';
      if (!(montos[i] > 0)) return setError(`Ingresa un importe mayor que cero${etiqueta}.`);
      if (partes[i].metodo === 'efectivo' && tieneCentimosSueltos(montos[i])) {
        return setError(`En efectivo el importe va con un solo decimal${etiqueta}: por ejemplo ${soles(truncarA10Centimos(montos[i]))}. Ya no circulan monedas de 1 céntimo.`);
      }
    }
    if (suma > totalCuota) {
      if (conEfectivo && tieneCentimosSueltos(totalCuota)) {
        return setError(`En efectivo se cobra hasta ${soles(truncarA10Centimos(totalCuota))}: no se cobra de más; los céntimos que faltan ${esUltima ? 'los asume la empresa' : `pasan a la cuota ${pendiente.numero + 1}`}.`);
      }
      return setError(mora > 0
        ? `El importe supera la cuota más la mora (${soles(totalCuota)}).`
        : `El importe supera el saldo de la cuota (${soles(saldoCuota)}).`);
    }

    const seguro = await confirmar({
      titulo: '¿Registrar este pago?',
      mensaje: textoRedondeo
        ? `${textoRedondeo} Un pago registrado no se puede editar ni borrar.`
        : soloMora
        ? `Todo el pago va a la mora: ${moraQueda > 0 ? `quedan ${soles(moraQueda)} de mora` : 'la mora queda pagada'} y la cuota sigue en ${soles(saldoCuota)}. La mora se detiene hasta el próximo vencimiento. Un pago registrado no se puede editar ni borrar.`
        : quedara > 0
        ? `Es un pago parcial: la cuota quedará con ${soles(quedara)} y se puede completar con más pagos después.${abonoChico
          ? ` Como abona menos del ${abonoMinPct} % de la cuota (${soles(minimoAbono)}), la mora no se detiene.` : ''} Un pago registrado no se puede editar ni borrar.`
        : 'Un pago registrado no se puede editar ni borrar. Revisa que el dinero ya esté en caja.',
      detalle: [
        ['Préstamo', `${prestamo.codigo} · ${prestamo.cliente}`],
        ['Cuota', `N.° ${pendiente.numero}`],
        ...(mora > 0 ? [['Mora', `${soles(mora)} (${cobro.dias} día(s) con mora) · a la cuota: ${soles(aCuota)}`]] : []),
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
    const medios = partes.map((x, i) => ({ metodo: x.metodo, importe: montos[i], referencia: x.referencia.trim() || null }));
    // pagar_cuota registra la operación; el cliente pide boleta o factura después (40)
    let { data, error: eRpc } = await supabase.rpc('pagar_cuota', {
      p_cuota_id: pendiente.id, p_fecha: fechaPago, p_pagos: medios,
    });
    let compId = data?.comprobante ?? null;
    if (eRpc?.code === 'PGRST202') {   // aún no se ejecutó el 31: como antes, sin comprobante
      ({ data, error: eRpc } = await supabase.rpc('registrar_pago_dividido', {
        p_cuota_id: pendiente.id, p_fecha: fechaPago, p_pagos: medios,
      }));
      data = { pagos: data };
      compId = null;
    }
    setGuardando(false);
    if (eRpc) {
      if (eRpc.code === '42501') return setError('Tu rol no tiene permiso para registrar pagos.');
      // 23505: dos cajeros registraron a la vez el mismo N.º de operación (lo frena el índice único)
      if (eRpc.code === '23505') return setError('Ese N.º de operación ya está registrado. Verifícalo con el cliente.');
      return setError(eRpc.message);
    }

    const ids = data?.pagos || [];
    const [{ data: gs }, { data: comp }] = await Promise.all([
      supabase.from('pagos').select('id, codigo, importe, saldo_prestamo, saldo_cuota').in('id', ids).order('codigo'),
      compId
        ? supabase.from('comprobantes').select('id, tipo, serie, numero').eq('id', compId).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    setHecho({ pagos: gs || [], comprobante: comp, importe: suma, mora: Math.min(suma, mora), saldoPrestamo: Math.round((Number(gs?.[gs.length - 1]?.saldo_prestamo ?? 0) - (esUltima ? redondeo : 0)) * 100) / 100,
      saldoCuota: redondeo > 0 ? 0 : quedara, textoRedondeo,
      esEmpresa: prestamo.es_empresa, ruc: prestamo.ruc });
    // El aviso "Pago registrado" (y la boleta o factura) está arriba de la página
    window.scrollTo({ top: 0, behavior: 'smooth' });
    document.querySelector('main')?.scrollTo?.({ top: 0, behavior: 'smooth' });

    await cargarPrestamo(prestamo.id);
    cargarRecientes();
    cerrarLinksAnulados(prestamo.id);
  }

  const cancelado = prestamo && prestamo.estado_actual === 'cancelado';
  const extrajudicial = prestamo && prestamo.estado_actual === 'extrajudicial';
  const cobrable = prestamo && pendiente && !extrajudicial;

  return (
    <div className="pagina pagina-ancha">
      {dialogo}
      <div className="cabecera-pagina">
        <div>
          <h1>Pagos</h1>
          <p className="suave">
            Se paga siempre la cuota más antigua pendiente, en uno o varios pagos, con efectivo, Yape o transferencia.
            Los pagos no se pueden editar ni borrar.
          </p>
        </div>
      </div>

      {qrPagado && (
        <div className="pago-recibido" role="status">
          <div className="pago-recibido-check" aria-hidden="true">✓</div>
          <div>
            <strong>¡Pago recibido!</strong>
            <p>
              {soles(qrPagado.importe)} {qrPagado.medio ? `con ${qrPagado.medio}` : 'por Mercado Pago'}
              {qrPagado.mora > 0 && <> (incluye {soles(qrPagado.mora)} de mora)</>}. Ya quedó registrado.
            </p>
            {qrPagado.comprobante
              ? <EnlaceComprobante comprobante={qrPagado.comprobante} boton />
              : qrPagado.buscado && qrPagado.pagoId && (
                <ElegirComprobante key={qrPagado.pagoId} pagoId={qrPagado.pagoId} esEmpresa={!!prestamo?.es_empresa}
                  rucConocido={prestamo?.ruc} onEmitido={cargarRecientes} />
              )}
          </div>
          <button type="button" className="btn-enlace chico" onClick={() => setQrPagado(null)}>Cerrar</button>
        </div>
      )}

      {hecho && (
        <div className="pago-hecho" role="status">
          <div className="pago-hecho-cab">
            <span className="pago-recibido-check" aria-hidden="true">✓</span>
            <div>
              <span className="suave chico">{hecho.pagos.length > 1 ? 'Pagos registrados' : 'Pago registrado'} · {hecho.pagos.map((g) => g.codigo).join(', ')}</span>
              <strong className="pago-hecho-monto">{soles(hecho.importe)}</strong>
            </div>
          </div>
          <p className="pago-hecho-detalle">
            {hecho.mora > 0 && <>Incluye {soles(hecho.mora)} de mora. </>}
            {hecho.saldoCuota > 0 && <>La cuota queda con {soles(hecho.saldoCuota)}. </>}
            {hecho.textoRedondeo && <>{hecho.textoRedondeo} </>}
            Saldo del préstamo: <strong>{soles(hecho.saldoPrestamo)}</strong>.
          </p>
          <div>
            {hecho.comprobante
              ? <EnlaceComprobante comprobante={hecho.comprobante} boton />
              : hecho.pagos[0] && (
                <ElegirComprobante key={hecho.pagos[0].id} pagoId={hecho.pagos[0].id} esEmpresa={!!hecho.esEmpresa}
                  rucConocido={hecho.ruc} onEmitido={cargarRecientes} />
              )}
          </div>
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
                          {p.otra_sede && <><span className="badge badge-otra-sede">Sede {nombreSede(sedes, p.otra_sede)}</span>{' '}</>}
                          <span className={`badge badge-${p.estado_actual}`}>{estadoTexto(p.estado_actual)}</span>{' '}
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
                  <span className={`badge badge-${prestamo.estado_actual}`}>{estadoTexto(prestamo.estado_actual)}</span>{' '}
                  {prestamo.otra_sede
                    ? <span className="badge badge-otra-sede">Préstamo de la sede {nombreSede(sedes, prestamo.otra_sede)}</span>
                    : <Link className="enlace-cliente" to={`/prestamos/${prestamo.id}`}>Ver historial</Link>}
                </div>
              </div>
              <div className="cupo">
                <span className="suave chico">Saldo del préstamo</span>
                <strong>{soles(prestamo.saldo_pendiente)}</strong>
              </div>
              <button type="button" className="btn btn-sec btn-auto btn-chico"
                onClick={() => { setPrestamo(null); setCuotas([]); setHecho(null); }}>Cambiar</button>
            </div>
          )}
        </section>

        {prestamo && cancelado && (
          <div className="alerta alerta-ok">Este préstamo está cancelado: no tiene saldo pendiente.</div>
        )}
        {extrajudicial && (
          <div className="alerta alerta-error" role="status">
            Este préstamo está en <strong>cobranza judicial</strong> (pasaron 360 días sin pagos): ya no puede recibir pagos.
          </div>
        )}

        {cobrable && (
          <>
            <section className="bloque">
              <h2>2. Cuota a pagar</h2>
              <div className="cobro-cuota">
                <div className="total-cobrar">
                  <span className="total-cobrar-titulo">Total a cobrar</span>
                  <strong className="total-cobrar-monto">{soles(totalCuota)}</strong>
                  <span className="total-cobrar-desglose">
                    Cuota {soles(saldoCuota)}{mora > 0 && <> + mora <strong className="txt-error">{soles(mora)}</strong></>}
                  </span>
                </div>
                <dl className="cobro-cuota-datos">
                  <div><dt>Cuota</dt><dd>N.º {pendiente.numero} de {cuotas.length}</dd></div>
                  <div><dt>Vence</dt><dd className={vencida ? 'txt-error' : ''}>{fecha(pendiente.fecha_vencimiento)}{vencida && ' · vencida'}</dd></div>
                  {mora > 0 && <div><dt>Días con mora</dt><dd className="txt-error">{cobro.dias}</dd></div>}
                  {Number(pendiente.monto_pagado) > 0 && <div><dt>Ya abonado</dt><dd>{soles(pendiente.monto_pagado)}</dd></div>}
                </dl>
              </div>
              {mora > 0 && (
                <details className="ayuda-plegable">
                  <summary>¿Cómo se calcula la mora?</summary>
                  <p className="ayuda">
                    Es el 1 % diario sobre lo que falta de la cuota más la mora acumulada, y se cobra junto con ella: lo que
                    se recibe cubre primero la mora y el resto va a la cuota. Si el cliente amortiza {abonoMinPct > 0
                      ? <>al menos el {abonoMinPct} % de la cuota ({soles(minimoAbono)})</> : 'una parte de la cuota'}, no
                    corre mora hasta el vencimiento de la siguiente cuota; después vuelve a correr sobre lo que quede.
                  </p>
                </details>
              )}
            </section>

            <section className="bloque">
              <h2>3. Pago</h2>
              {esAdmin ? (
                <div className="campo" style={{ maxWidth: 260 }}>
                  <label htmlFor="fechaPago">Fecha de pago</label>
                  <CampoFecha id="fechaPago" min={prestamo?.fecha_minima} max={hoy} value={fechaPago}
                    onChange={(e) => setFechaPago(e.target.value)} />
                </div>
              ) : (
                <p className="fecha-pago-fija" title="Solo el administrador puede registrar un pago con fecha pasada">
                  Fecha de pago: <strong>hoy, {fecha(hoy)}</strong>
                </p>
              )}

              {partes.map((x, i) => (
                <div className="medio-pago" key={i}>
                  {partes.length > 1 && <div className="medio-pago-titulo">Medio {i + 1}</div>}
                  <div className="medio-pago-fila">
                    <div className="campo">
                      <span className="etiqueta-campo" id={`metodo${i}`}>Medio de pago</span>
                      <div className="segmentado medios-pago" role="group" aria-labelledby={`metodo${i}`}>
                        {Object.entries(METODOS_CAJA).map(([v, t]) => (
                          <button key={v} type="button" className={x.metodo === v ? 'activo' : ''} aria-pressed={x.metodo === v}
                            onClick={() => cambiarParte(i, 'metodo', v)}>{t}</button>
                        ))}
                      </div>
                    </div>
                    <div className="campo campo-importe">
                      <label htmlFor={`importe${i}`}>Importe</label>
                      <div className="importe-grande">
                        <span aria-hidden="true">S/</span>
                        <input id={`importe${i}`} inputMode="decimal" value={x.importe} placeholder="0.00"
                          onChange={(e) => cambiarParte(i, 'importe', e.target.value.replace(',', '.'))} />
                      </div>
                    </div>
                  </div>
                  {x.metodo === 'efectivo' && (() => {
                    const op = opcionesEfectivo(i);
                    if (!op) return null;
                    return (
                      <div className="opciones-efectivo">
                        <span className="chico">
                          Faltan {soles(op.falta)}: en efectivo (sin monedas de 1 céntimo) se cobra
                        </span>
                        <div className="opciones-efectivo-botones">
                          <button type="button" className={`btn btn-sec btn-auto btn-chico${montos[i] === op.abajo ? ' activo' : ''}`}
                            onClick={() => cambiarParte(i, 'importe', op.abajo.toFixed(2))}>
                            {soles(op.abajo)}
                            <span className="suave chico"> · {esUltima ? 'la empresa asume' : `pasan a la cuota ${pendiente.numero + 1}`} {soles(Math.round((op.falta - op.abajo) * 100) / 100)}</span>
                          </button>
                        </div>
                        <span className="suave chico">No se cobra de más (Código de Protección al Consumidor).</span>
                      </div>
                    );
                  })()}
                  {x.metodo === 'yape' && (
                    <CobroYape prestamo={prestamo} importe={montos[i]} mora={mora} total={totalCuota} onPagado={alCobrar} />
                  )}
                  {x.metodo === 'transferencia' && (
                    <CobroTransferencia prestamo={prestamo} importe={montos[i]} mora={mora} total={totalCuota}
                      onPagado={alCobrar} />
                  )}
                  {i > 0 && (
                    <button type="button" className="btn-enlace" onClick={() => setPartes((ps) => ps.filter((_, k) => k !== i))}>
                      Quitar este medio
                    </button>
                  )}
                </div>
              ))}

              {abonoChico && (
                <div className="alerta alerta-aviso">
                  Este abono va {soles(aCuota)} a la cuota, menos del {abonoMinPct} % ({soles(minimoAbono)}): se acepta, pero
                  la mora no se detiene y no cuenta como pago para el plazo de cobranza judicial.
                </div>
              )}
              {partes.length < 5 && (
                <button type="button" className="btn-enlace" onClick={agregarMedio}>+ Pagar con otro medio también</button>
              )}
              {!prestamo.otra_sede && (
                <p className="ayuda">
                  Una cuota se puede pagar en varios pagos y con medios distintos. Si el cliente no está en la sede,
                  envíale el <Link className="enlace-cliente" to={`/prestamos/${prestamo.id}`}>link de pago</Link> desde el préstamo.
                </p>
              )}
            </section>

            {/* Para cualquier medio: con lo escrito, o la cuota completa si aún no hay importe */}
            <DetallePago numero={pendiente.numero}
              aCuota={suma > 0 ? Math.min(aCuota, saldoCuota) : saldoCuota}
              mora={suma > 0 ? Math.min(suma, mora) : mora} dias={cobro.dias}
              partes={partes} montos={montos} quedara={suma > 0 ? (redondeo > 0 ? 0 : quedara) : 0} />

            {error && <div className="alerta alerta-error" role="alert">{error}</div>}
            <div className="resumen-cobro">
              <div className="resumen-cobro-cifras">
                <div>
                  <span className="suave chico">Recibido</span>
                  <strong>{soles(suma)}</strong>
                </div>
                <div>
                  <span className="suave chico">de</span>
                  <strong>{soles(totalCuota)}</strong>
                </div>
                <div className={`resumen-cobro-estado${textoRedondeo ? ' aviso' : soloMora ? ' parcial' : quedara > 0 && suma > 0 ? ' parcial' : suma > 0 && quedara <= 0 ? ' completo' : ''}`}>
                  {textoRedondeo
                    ? textoRedondeo
                    : soloMora
                    ? <>Solo mora: {moraQueda > 0 ? <>quedan <strong>{soles(moraQueda)}</strong> de mora</> : 'paga toda la mora'}; la cuota sigue en <strong>{soles(saldoCuota)}</strong></>
                    : quedara > 0 && suma > 0
                    ? <>Pago parcial: la cuota quedará con <strong>{soles(quedara)}</strong></>
                    : suma > 0 && quedara <= 0
                    ? 'Cubre toda la cuota'
                    : 'Escribe el importe que entrega el cliente'}
                </div>
              </div>
              <div className="resumen-cobro-accion">
                {conQr ? (
                  <p className="ayuda">
                    {partes.length > 1
                      ? 'Primero cobra el Yape o la transferencia en su recuadro: se registra solo y aquí queda lo que falta para los demás medios.'
                      : 'Este pago se registra solo al cobrarlo en su recuadro.'}
                  </p>
                ) : (
                  <button className="btn btn-auto btn-grande" disabled={guardando || !(saldoCuota > 0) || !(suma > 0)}>
                    {guardando ? 'Registrando…' : `Registrar pago de ${soles(suma)}`}
                  </button>
                )}
                <span className="suave chico">Después de cobrar, el cliente elige boleta o factura.</span>
              </div>
            </div>
          </>
        )}
      </form>

      <section className="seccion" style={{ marginTop: '1.75rem' }}>
        <h2>Últimos pagos registrados</h2>
        <div className="tabla-wrap">
          <table className="tabla">
            <thead>
              <tr><th>Código</th><th>Fecha</th><th>Cliente</th><th>Préstamo</th><th>Cuota</th><th>Método</th><th>Importe</th><th>Comprobante</th></tr>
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
                  <td>
                    {soles(Number(g.importe) + Number(g.mora || 0))}
                    {g.es_adelanto && <span className="badge badge-pendiente" style={{ marginLeft: 6 }}>Adelanto</span>}
                    {Number(g.mora) > 0 && <div className="suave chico">incluye {soles(g.mora)} de mora</div>}
                  </td>
                  <td>
                    {comprobanteDe(g) || !('comprobante_pagos' in g)
                      ? <EnlaceComprobante comprobante={comprobanteDe(g)} />
                      : <ElegirComprobante pagoId={g.id} compacto esEmpresa={g.prestamos?.clientes?.tipo === 'juridica'}
                          rucConocido={g.prestamos?.clientes?.ruc ?? ''} onEmitido={cargarRecientes} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {totalPagos > PAGOS_POR_PAGINA && (
          <div className="paginacion">
            <button type="button" className="btn btn-sec btn-auto" disabled={paginaPagos === 0}
              onClick={() => setPaginaPagos((n) => n - 1)}>← Anterior</button>
            <span className="suave chico">
              Página {paginaPagos + 1} de {Math.ceil(totalPagos / PAGOS_POR_PAGINA)} · {totalPagos} pagos
            </span>
            <button type="button" className="btn btn-sec btn-auto" disabled={(paginaPagos + 1) * PAGOS_POR_PAGINA >= totalPagos}
              onClick={() => setPaginaPagos((n) => n + 1)}>Siguiente →</button>
          </div>
        )}
      </section>
    </div>
  );
}