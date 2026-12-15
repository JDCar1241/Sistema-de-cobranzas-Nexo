import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { supabase } from '../lib/supabase';
import { enviarASunat } from '../lib/api';
import { soles, fecha, numComprobante } from '../lib/fmt';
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
        .select('*, prestamos(codigo), comprobante_pagos(pagos(id, codigo, interes, mora, fecha_pago, cuotas(numero)))')
        .eq('id', id).single();
      if (cancelado) return;
      if (e) return setError('No se encontró el comprobante.');
      setC(data);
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
  const cobradoCuota = Number(c.interes) + Number(c.capital || 0);   // lo cobrado de la cuota, con IGV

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

      <article className="constancia comprobante">
        <header className="constancia-cab">
          <div>
            <strong className="constancia-marca">{EMPRESA.razonSocial}</strong>
            <div className="suave chico">Domicilio fiscal: {EMPRESA.domicilio}</div>
            {sede && <div className="suave chico">Establecimiento anexo: Sede {sede.ciudad}, {sede.direccion}</div>}
          </div>
          <div className="comprobante-recuadro">
            <span>R.U.C. N.º {EMPRESA.ruc}</span>
            <strong>{titulo}</strong>
            <span>{num}</span>
          </div>
        </header>

        <dl className="constancia-datos">
          <div><dt>Fecha de emisión</dt><dd>{fecha(c.fecha_emision)}</dd></div>
          <div><dt>Hora de emisión</dt><dd>{hora(c.created_at)}</dd></div>
          <div><dt>{esFactura ? 'Señor(es) / razón social' : 'Adquirente'}</dt><dd>{c.cliente_nombre}</dd></div>
          <div><dt>{c.doc_tipo === 'RUC' ? 'R.U.C.' : 'D.N.I.'}</dt><dd>{c.doc_numero}</dd></div>
          {esFactura && <div><dt>Dirección del adquirente</dt><dd>{c.cliente_direccion || '—'}</dd></div>}
          <div><dt>Tipo de moneda</dt><dd>Soles (PEN)</dd></div>
          <div><dt>Tipo de operación</dt><dd>Venta interna (0101)</dd></div>
          <div><dt>Forma de pago</dt><dd>Contado</dd></div>
        </dl>

        <div className="tabla-wrap">
          <table className="tabla comprobante-detalle">
            <thead>
              <tr>
                <th className="num">Cant.</th><th>U.M.</th><th>Descripción</th>
                <th className="num">Valor unit.</th><th className="num">Precio unit.</th><th className="num">Valor de venta</th>
              </tr>
            </thead>
            <tbody>
              {cobradoCuota > 0 && (
                <tr>
                  <td className="num">1.00</td>
                  <td>ZZ</td>
                  <td>
                    Cuota{cuota ? ` N.º ${cuota}` : ''} del préstamo {c.prestamos?.codigo} (gravado)
                    {Number(c.capital) > 0 && Number(c.interes) > 0 && (
                      <div className="suave chico">Interés {soles(c.interes)} + amortización de capital {soles(c.capital)}</div>
                    )}
                  </td>
                  <td className="num">{dos(c.gravado)}</td>
                  <td className="num">{dos(cobradoCuota)}</td>
                  <td className="num">{dos(c.gravado)}</td>
                </tr>
              )}
              {Number(c.inafecto) > 0 && (
                <tr>
                  <td className="num">1.00</td>
                  <td>ZZ</td>
                  <td>Mora por atraso{cuota ? ` de la cuota N.º ${cuota}` : ''} (inafecto)</td>
                  <td className="num">{dos(c.inafecto)}</td>
                  <td className="num">{dos(c.inafecto)}</td>
                  <td className="num">{dos(c.inafecto)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="comprobante-pie">
          <div className="comprobante-qr">
            {qr && <img src={qr} alt={`Código QR de la ${titulo.toLowerCase()} ${num}`} />}
            {hash && <div className="chico"><span className="suave">Valor resumen:</span> <code>{hash}</code></div>}
          </div>
          <dl className="comprobante-totales">
            <div><dt>Op. gravada</dt><dd>{soles(c.gravado)}</dd></div>
            <div><dt>Op. exonerada</dt><dd>{soles(0)}</dd></div>
            <div><dt>Op. inafecta</dt><dd>{soles(c.inafecto)}</dd></div>
            <div><dt>Total descuentos</dt><dd>{soles(0)}</dd></div>
            <div><dt>IGV (18 %)</dt><dd>{soles(c.igv)}</dd></div>
            <div className="comprobante-total"><dt>Importe total</dt><dd>{soles(c.total)}</dd></div>
          </dl>
        </div>
        <p className="chico"><strong>SON:</strong> {montoEnLetras(c.total).toUpperCase()}</p>

        <footer className="constancia-pie suave chico">
          Representación impresa de la {titulo.toLowerCase()} {num}.
          {' '}Pago{pagos.length > 1 ? 's' : ''} {pagos.map((g) => g.codigo).join(', ')} · Préstamo {c.prestamos?.codigo}.
          <br />
          {sunat?.proveedor === 'sunat' && sunat.estado === 'aceptado'
            ? <>Representación impresa del comprobante electrónico aceptado por SUNAT{sunat.modo === 'demo' ? ' en su entorno de pruebas (beta), sin efecto tributario' : ''}.</>
            : sunat?.serie && sunat.proveedor !== 'sunat'
            ? <>Emitido electrónicamente por Nubefact como {sunat.serie}-{sunat.numero}{sunat.modo === 'demo' ? ' (cuenta de pruebas, sin efecto tributario)' : ''}: el documento oficial es su PDF.</>
            : 'Proyecto académico: emisor ficticio, el comprobante no fue enviado a SUNAT y su valor resumen es simulado.'}
        </footer>
      </article>
    </div>
  );
}
