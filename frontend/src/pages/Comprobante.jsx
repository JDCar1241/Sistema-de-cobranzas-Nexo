import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { supabase } from '../lib/supabase';
import { enviarASunat } from '../lib/api';
import { soles, fecha, numComprobante, METODO } from '../lib/fmt';
import { montoEnLetras } from '../lib/letras';
import { EMPRESA } from '../config/empresa';
import { SEDES } from '../config/sedes';

// Representación impresa de la boleta o factura de un pago (31_comprobantes.sql), con los
// elementos que exige SUNAT para comprobantes electrónicos (R. S. 097-2012/SUNAT y anexos):
// emisor y RUC, denominación, serie-correlativo, fecha y hora, adquirente con su tipo de
// documento, detalle con unidad de medida, valor y precio unitario, totales por tipo de
// operación, IGV, importe en letras, valor resumen y código QR.
// La cuota cobrada (interés + capital) es una sola línea gravada: ya incluye el IGV, y se
// muestra su valor de venta y el IGV por separado (39_igv_toda_la_cuota.sql).
// La mora va como operación inafecta. El importe total es todo lo pagado.
const TITULO = { boleta: 'Boleta de venta electrónica', factura: 'Factura electrónica' };
// "DOS Y 20/100 SOLES", como en la representación impresa de SUNAT
const enLetras = (n) => montoEnLetras(n).replace(/ con (\d+\/100)/, ' y $1').toUpperCase();
// Catálogo 01 (tipo de comprobante) y catálogo 06 (tipo de documento de identidad)
const COD_TIPO = { factura: '01', boleta: '03' };
const COD_DOC = { DNI: '1', RUC: '6' };
const hora = (ts) => new Date(ts).toLocaleTimeString('es-PE', {
  timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const dos = (n) => Number(n).toFixed(2);

// Estado del envío a SUNAT, directo o por Nubefact (41_comprobantes_sunat.sql, 43_sunat_directo.sql)
const ESTADO_SUNAT = {
  pendiente: ['badge-pendiente', 'Pendiente de envío'],
  enviado: ['badge-pendiente', 'Enviado: esperando a SUNAT'],
  aceptado: ['badge-vigente', 'Aceptado por SUNAT'],
  rechazado: ['badge-vencido', 'Rechazado por SUNAT'],
  error: ['badge-vencido', 'No se pudo emitir'],
};

// Descarga un archivo generado en el navegador (XML firmado o CDR de SUNAT)
function descargar(nombre, contenido, tipo, base64 = false) {
  const datos = base64 ? Uint8Array.from(atob(contenido), (ch) => ch.charCodeAt(0)) : contenido;
  const url = URL.createObjectURL(new Blob([datos], { type: tipo }));
  const a = Object.assign(document.createElement('a'), { href: url, download: nombre });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Valor resumen: SHA-256 en base64 de los datos del comprobante (como el DigestValue del XML)
async function valorResumen(texto) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export default function Comprobante() {
  const { id } = useParams();
  const [c, setC] = useState(null);
  const [error, setError] = useState('');
  const [hash, setHash] = useState('');
  const [qr, setQr] = useState('');
  const [sunat, setSunat] = useState(null);        // fila de comprobantes_sunat (null = aún no se envía)
  const [apagado, setApagado] = useState(false);   // el backend no tiene facturación electrónica configurada
  const [enviando, setEnviando] = useState(false);
  const [errorEnvio, setErrorEnvio] = useState('');
  const [redondeos, setRedondeos] = useState([]);  // redondeo del efectivo de sus pagos (47 y 48)
  const autoEnviado = useRef(false);

  const cargarSunat = useCallback(async () => {
    const { data, error: e } = await supabase.from('comprobantes_sunat').select('*').eq('comprobante_id', id).maybeSingle();
    if (e) return undefined;   // sin 41_comprobantes_sunat.sql: se muestra como antes
    setSunat(data);
    return data;
  }, [id]);

  const enviar = useCallback(async () => {
    setEnviando(true); setErrorEnvio('');
    try {
      const r = await enviarASunat(id);
      if (r?.estado === 'apagado') setApagado(true);
      await cargarSunat();
    } catch (e) {
      setErrorEnvio(e.message || 'No se pudo enviar a SUNAT.');
    } finally {
      setEnviando(false);
    }
  }, [id, cargarSunat]);

  // Al abrirlo: si aún no está en SUNAT (o falta su respuesta), se envía o consulta solo una vez
  useEffect(() => {
    if (!c || autoEnviado.current) return;
    autoEnviado.current = true;
    cargarSunat().then((fila) => {
      if (fila === undefined) return;
      if (!fila || fila.estado === 'pendiente' || fila.estado === 'enviado') enviar();
    });
  }, [c, cargarSunat, enviar]);

  useEffect(() => {
    let cancelado = false;
    (async () => {
      const { data, error: e } = await supabase.from('comprobantes')
        .select('*, prestamos(codigo), comprobante_pagos(pagos(id, codigo, interes, mora, fecha_pago, metodo, cuotas(numero)))')
        .eq('id', id).single();
      if (cancelado) return;
      if (e) return setError('No se encontró el comprobante.');
      setC(data);
      // sin 47/48 la tabla no existe: no se muestra nada
      const ids = (data.comprobante_pagos || []).map((x) => x.pagos?.id).filter(Boolean);
      if (ids.length) {
        const { data: rs } = await supabase.from('redondeos_efectivo').select('*, cuotas!redondeos_efectivo_cuota_destino_fkey(numero)').in('pago_id', ids);
        if (!cancelado) setRedondeos(rs || []);
      }
    })();
    return () => { cancelado = true; };
  }, [id]);

  // Código QR con el formato de SUNAT:
  // RUC | tipo | serie | número | IGV | total | fecha | tipo doc. adquirente | n.º doc. | valor resumen |
  useEffect(() => {
    if (!c) return;
    let cancelado = false;
    (async () => {
      // Emitido electrónicamente: QR y valor resumen reales
      if (sunat?.cadena_qr) {
        const url = await QRCode.toDataURL(sunat.cadena_qr, { width: 360, margin: 1, errorCorrectionLevel: 'Q' });
        if (!cancelado) { setHash(sunat.codigo_hash || ''); setQr(url); }
        return;
      }
      const base = [EMPRESA.ruc, COD_TIPO[c.tipo], c.serie, String(c.numero).padStart(8, '0'),
        dos(c.igv), dos(c.total), c.fecha_emision, COD_DOC[c.doc_tipo], c.doc_numero];
      const h = await valorResumen(`${base.join('|')}|${c.id}`);
      const url = await QRCode.toDataURL(`${[...base, h].join('|')}|`, { width: 360, margin: 1, errorCorrectionLevel: 'Q' });
      if (!cancelado) { setHash(h); setQr(url); }
    })().catch(() => {});
    return () => { cancelado = true; };
  }, [c, sunat]);

  if (error) {
    return (
      <div className="pagina">
        <div className="alerta alerta-error" role="alert">{error}</div>
        <Link className="btn btn-sec btn-auto" to="/pagos">Volver a pagos</Link>
      </div>
    );
  }
  if (!c) return <div className="estado-pantalla">Cargando…</div>;

  const pagos = (c.comprobante_pagos || []).map((x) => x.pagos).filter(Boolean)
    .sort((a, b) => a.codigo.localeCompare(b.codigo));
  const cuota = pagos[0]?.cuotas?.numero;
  const sede = SEDES.find((s) => s.slug === c.sede);
  const esFactura = c.tipo === 'factura';
  const num = numComprobante(c);
  const titulo = TITULO[c.tipo];
  // Observación: préstamo, cuota, pagos y medios, y el redondeo del efectivo si lo hubo
  const medios = [...new Set(pagos.map((g) => METODO[g.metodo]).filter(Boolean))].join(', ');
  const textoRedondeo = redondeos.map((r) => {
    const destino = r.cuotas?.numero;
    if (r.tipo === 'descuento') return `Redondeo del efectivo + ${soles(r.monto)} (descuento en la cuota N.° ${destino})`;
    if (r.tipo === 'traslado') return `Redondeo del efectivo − ${soles(r.monto)} (pasa a la cuota N.° ${destino})`;
    return `Redondeo del efectivo − ${soles(r.monto)} (asumido por la empresa)`;
  }).join(' · ');
  const observacion = [
    `Préstamo ${c.prestamos?.codigo ?? ''}`,
    cuota ? `Cuota N.° ${cuota}` : null,
    `Pago${pagos.length > 1 ? 's' : ''} interno${pagos.length > 1 ? 's' : ''} ${pagos.map((g) => g.codigo).join(', ')}`,
    medios || null,
    textoRedondeo || null,
  ].filter(Boolean).join(' · ');

  return (
    <div className="pagina">
      <div className="acciones no-imprimir comprobante-acciones" style={{ marginTop: 0, marginBottom: '1rem' }}>
        <button className="btn btn-auto" onClick={() => window.print()}>Imprimir {esFactura ? 'factura' : 'boleta'}</button>
        <Link className="btn btn-sec btn-auto" to="/pagos">Volver</Link>
      </div>

      {!apagado && (sunat || enviando || errorEnvio) && (
        <section className="tarjeta no-imprimir comprobante-sunat">
          <div className="comprobante-sunat-cab">
            <strong>SUNAT</strong>
            {sunat && <span className={`badge ${ESTADO_SUNAT[sunat.estado][0]}`}>{ESTADO_SUNAT[sunat.estado][1]}</span>}
            {enviando && <span className="suave chico">Enviando…</span>}
            {sunat?.modo === 'demo' && (
              <span className="suave chico">
                {sunat.proveedor === 'sunat' ? 'Entorno de pruebas (beta) de SUNAT' : 'Cuenta de pruebas de Nubefact'}: sin efecto tributario
              </span>
            )}
          </div>
          {sunat?.serie && sunat.proveedor !== 'sunat' && <p className="chico">Emitido en Nubefact como <strong>{sunat.serie}-{sunat.numero}</strong>.</p>}
          {sunat?.mensaje && <p className="chico suave">{sunat.mensaje}</p>}
          {errorEnvio && <p className="chico txt-error">{errorEnvio}</p>}
          <div className="acciones" style={{ marginTop: '.5rem' }}>
            {sunat?.enlace_pdf && <a className="btn btn-auto btn-chico" href={sunat.enlace_pdf} target="_blank" rel="noreferrer">PDF oficial</a>}
            {sunat?.enlace_xml && <a className="btn btn-sec btn-auto btn-chico" href={sunat.enlace_xml} target="_blank" rel="noreferrer">XML</a>}
            {sunat?.enlace_cdr && <a className="btn btn-sec btn-auto btn-chico" href={sunat.enlace_cdr} target="_blank" rel="noreferrer">CDR (constancia SUNAT)</a>}
            {sunat?.xml_firmado && (
              <button type="button" className="btn btn-sec btn-auto btn-chico"
                onClick={() => descargar(`${EMPRESA.ruc}-${COD_TIPO[c.tipo]}-${c.serie}-${c.numero}.xml`, sunat.xml_firmado, 'application/xml')}>
                XML firmado
              </button>
            )}
            {sunat?.cdr_base64 && (
              <button type="button" className="btn btn-sec btn-auto btn-chico"
                onClick={() => descargar(`R-${EMPRESA.ruc}-${COD_TIPO[c.tipo]}-${c.serie}-${c.numero}.zip`, sunat.cdr_base64, 'application/zip', true)}>
                CDR (constancia SUNAT)
              </button>
            )}
            {sunat?.estado !== 'aceptado' && (
              <button type="button" className="btn btn-sec btn-auto btn-chico" disabled={enviando} onClick={enviar}>
                {sunat?.estado === 'enviado' || sunat?.estado === 'rechazado' ? 'Consultar a SUNAT' : 'Enviar a SUNAT'}
              </button>
            )}
          </div>
        </section>
      )}

      <article className="boleta">
        <header className="boleta-cab">
          <div className="boleta-emisor">
            <strong className="boleta-razon">{EMPRESA.razonSocial.toUpperCase()}</strong>
            <div>{EMPRESA.domicilio.toUpperCase()}</div>
            {sede && <div>SEDE {sede.ciudad.toUpperCase()}: {sede.direccion.toUpperCase()}</div>}
          </div>
          <div className="boleta-recuadro">
            <strong>{titulo.toUpperCase()}</strong>
            <strong>RUC: {EMPRESA.ruc}</strong>
            <strong>{num}</strong>
          </div>
        </header>

        <div className="boleta-datos">
          <dl>
            <div><dt>Fecha de Emisión</dt><dd><strong>{fecha(c.fecha_emision)} {hora(c.created_at).slice(0, 5)}</strong></dd></div>
            <div><dt>Señor(es)</dt><dd><strong>{c.cliente_nombre.toUpperCase()}</strong></dd></div>
            <div><dt>{c.doc_tipo}</dt><dd><strong>{c.doc_numero}</strong></dd></div>
            <div><dt>Dirección del Cliente</dt><dd><strong>{(c.cliente_direccion || '—').toUpperCase()}</strong></dd></div>
            <div><dt>Tipo de Moneda</dt><dd><strong>SOLES</strong></dd></div>
            <div><dt>Observación</dt><dd>{observacion}</dd></div>
          </dl>
          <span className="boleta-forma">Forma de pago: Contado</span>
        </div>

        <table className="boleta-detalle">
          <thead>
            <tr><th>Cantidad</th><th>Unidad Medida</th><th className="izq">Descripción</th><th className="der">Valor Unitario</th></tr>
          </thead>
          <tbody>
            <tr>
              <td className="der">1.00</td>
              <td>UNIDAD</td>
              <td className="izq">PAGO DE CUOTA{cuota ? ` N.° ${cuota}` : ''} DEL PRÉSTAMO {c.prestamos?.codigo}</td>
              <td className="der">{dos(c.total)}</td>
            </tr>
          </tbody>
        </table>

        <div className="boleta-pie">
          <div className="boleta-son">
            <strong>SON: {enLetras(c.total)}</strong>
            <p>Cuota (interés y capital): operación gravada con IGV (incluido en lo pagado).</p>
            <p>Mora: operación inafecta.</p>
          </div>
          <dl className="boleta-totales">
            {[
              ['Sub Total Ventas', c.total],
              ['Anticipos', 0],
              ['Descuentos', 0],
              ['Valor Venta (Op. Gravada)', c.gravado],
              ['Op. Inafecta', c.inafecto],
              ['Op. Exonerada', 0],
              ['ISC', 0],
              ['IGV (18 %)', c.igv],
              ['Otros Cargos', 0],
            ].map(([t, v]) => <div key={t}><dt>{t} :</dt><dd>{soles(v)}</dd></div>)}
            <div className="boleta-total"><dt>Importe Total :</dt><dd>{soles(c.total)}</dd></div>
          </dl>
        </div>

        <div className="boleta-final">
          <div className="boleta-qr">
            {qr && <img src={qr} alt={`Código QR de la ${titulo.toLowerCase()} ${num}`} />}
          </div>
          <div className="boleta-representacion">Representación impresa de la {titulo.toLowerCase()}.</div>
        </div>
        {hash && <p className="boleta-hash">Valor resumen: <code>{hash}</code></p>}
      </article>

      <p className="boleta-nota suave chico">
        {sunat?.proveedor === 'sunat' && sunat.estado === 'aceptado'
          ? <>Comprobante electrónico aceptado por SUNAT{sunat.modo === 'demo' ? ' en su entorno de pruebas (beta), sin efecto tributario' : ''}.</>
          : sunat?.serie && sunat.proveedor !== 'sunat'
          ? <>Emitido electrónicamente por Nubefact como {sunat.serie}-{sunat.numero}{sunat.modo === 'demo' ? ' (cuenta de pruebas, sin efecto tributario)' : ''}: el documento oficial es su PDF.</>
          : 'Proyecto académico: emisor ficticio, el comprobante no fue enviado a SUNAT y su valor resumen es simulado.'}
      </p>
    </div>
  );
}
