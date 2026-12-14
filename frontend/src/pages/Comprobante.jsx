import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { supabase } from '../lib/supabase';
import { soles, fecha, numComprobante } from '../lib/fmt';
import { montoEnLetras } from '../lib/letras';
import { EMPRESA } from '../config/empresa';
import { SEDES } from '../config/sedes';

// Representación impresa de la boleta o factura de un pago (31_comprobantes.sql), con los
// elementos que exige SUNAT para comprobantes electrónicos (R. S. 097-2012/SUNAT y anexos):
// emisor y RUC, denominación, serie-correlativo, fecha y hora, adquirente con su tipo de
// documento, detalle con unidad de medida, valor y precio unitario, totales por tipo de
// operación, IGV, importe en letras, valor resumen y código QR.
// El interés ya incluye el IGV: se muestra su valor de venta y el IGV por separado.
// La mora es una operación inafecta. El capital no va: solo figura en la constancia.
const TITULO = { boleta: 'Boleta de venta electrónica', factura: 'Factura electrónica' };
// Catálogo 01 (tipo de comprobante) y catálogo 06 (tipo de documento de identidad)
const COD_TIPO = { factura: '01', boleta: '03' };
const COD_DOC = { DNI: '1', RUC: '6' };
const hora = (ts) => new Date(ts).toLocaleTimeString('es-PE', {
  timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const dos = (n) => Number(n).toFixed(2);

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

  useEffect(() => {
    let cancelado = false;
    (async () => {
      const { data, error: e } = await supabase.from('comprobantes')
        .select('*, prestamos(codigo), comprobante_pagos(pagos(id, codigo, importe, interes, capital, mora, fecha_pago, cuotas(numero)))')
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
      const base = [EMPRESA.ruc, COD_TIPO[c.tipo], c.serie, String(c.numero).padStart(8, '0'),
        dos(c.igv), dos(c.total), c.fecha_emision, COD_DOC[c.doc_tipo], c.doc_numero];
      const h = await valorResumen(`${base.join('|')}|${c.id}`);
      const url = await QRCode.toDataURL(`${[...base, h].join('|')}|`, { width: 360, margin: 1, errorCorrectionLevel: 'Q' });
      if (!cancelado) { setHash(h); setQr(url); }
    })().catch(() => {});
    return () => { cancelado = true; };
  }, [c]);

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
  // Lo que el cliente pagó en total (igual a la constancia): interés + mora + capital
  const suma = (k) => pagos.reduce((s, g) => s + Number(g[k] || 0), 0);
  const capital = suma('capital');
  const pagado = suma('importe') + suma('mora');

  return (
    <div className="pagina">
      <div className="acciones no-imprimir comprobante-acciones" style={{ marginTop: 0, marginBottom: '1rem' }}>
        <button className="btn btn-auto" onClick={() => window.print()}>Imprimir {esFactura ? 'factura' : 'boleta'}</button>
        {pagos[0] && <Link className="btn btn-sec btn-auto" to={`/pagos/${pagos[0].id}/constancia`}>Ver constancia</Link>}
        <Link className="btn btn-sec btn-auto" to="/pagos">Volver</Link>
      </div>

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
              {Number(c.interes) > 0 && (
                <tr>
                  <td className="num">1.00</td>
                  <td>ZZ</td>
                  <td>Intereses compensatorios del préstamo {c.prestamos?.codigo}{cuota ? `, cuota N.º ${cuota}` : ''} (gravado)</td>
                  <td className="num">{dos(c.gravado)}</td>
                  <td className="num">{dos(c.interes)}</td>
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

        {capital > 0 && (
          <div className="comprobante-info">
            <strong>Información adicional: pago recibido</strong>
            <dl>
              <div><dt>Interés (con IGV)</dt><dd>{soles(c.interes)}</dd></div>
              {Number(c.inafecto) > 0 && <div><dt>Mora</dt><dd>{soles(c.inafecto)}</dd></div>}
              <div><dt>Amortización de capital (no es venta)</dt><dd>{soles(capital)}</dd></div>
              <div className="comprobante-info-total"><dt>Total pagado</dt><dd>{soles(pagado)}</dd></div>
            </dl>
            <span className="suave chico">
              La amortización de capital es la devolución del dinero prestado: no está gravada con IGV y no forma parte
              del importe total de este comprobante. El detalle está en la constancia de pago.
            </span>
          </div>
        )}

        <footer className="constancia-pie suave chico">
          Representación impresa de la {titulo.toLowerCase()} {num}.
          {' '}Pago{pagos.length > 1 ? 's' : ''} {pagos.map((g) => g.codigo).join(', ')} · Préstamo {c.prestamos?.codigo}.
          <br />
          Proyecto académico: emisor ficticio, el comprobante no fue enviado a SUNAT y su valor resumen es simulado.
        </footer>
      </article>
    </div>
  );
}
