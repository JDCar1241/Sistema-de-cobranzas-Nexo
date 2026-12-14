import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { soles, fecha, numComprobante } from '../lib/fmt';
import { montoEnLetras } from '../lib/letras';
import { EMPRESA } from '../config/empresa';
import { SEDES } from '../config/sedes';

// Representación impresa de la boleta o factura de un pago (31_comprobantes.sql).
// El interés ya incluye el IGV: se muestra su valor de venta y el IGV por separado.
// La mora es una operación inafecta. El capital no va: solo figura en la constancia.
const TITULO = { boleta: 'Boleta de venta electrónica', factura: 'Factura electrónica' };

export default function Comprobante() {
  const { id } = useParams();
  const [c, setC] = useState(null);
  const [error, setError] = useState('');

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

  return (
    <div className="pagina">
      <div className="acciones no-imprimir" style={{ marginTop: 0, marginBottom: '1rem' }}>
        <button className="btn btn-auto" onClick={() => window.print()}>Imprimir {esFactura ? 'factura' : 'boleta'}</button>
        {pagos[0] && <Link className="btn btn-sec btn-auto" to={`/pagos/${pagos[0].id}/constancia`}>Ver constancia</Link>}
        <Link className="btn btn-sec btn-auto" to="/pagos">Volver</Link>
      </div>

      <article className="constancia comprobante">
        <header className="constancia-cab">
          <div>
            <strong className="constancia-marca">{EMPRESA.razonSocial}</strong>
            <div className="suave chico">Domicilio fiscal: {EMPRESA.domicilio}</div>
            {sede && <div className="suave chico">Establecimiento: Sede {sede.ciudad}, {sede.direccion}</div>}
          </div>
          <div className="comprobante-recuadro">
            <span>RUC {EMPRESA.ruc}</span>
            <strong>{TITULO[c.tipo]}</strong>
            <span>{num}</span>
          </div>
        </header>

        <dl className="constancia-datos">
          <div><dt>Fecha de emisión</dt><dd>{fecha(c.fecha_emision)}</dd></div>
          <div><dt>Moneda</dt><dd>Soles (PEN)</dd></div>
          <div><dt>{esFactura ? 'Razón social' : 'Cliente'}</dt><dd>{c.cliente_nombre}</dd></div>
          <div><dt>{c.doc_tipo}</dt><dd>{c.doc_numero}</dd></div>
          {esFactura && <div><dt>Dirección del cliente</dt><dd>{c.cliente_direccion || '—'}</dd></div>}
          <div><dt>Forma de pago</dt><dd>Contado</dd></div>
        </dl>

        <table className="tabla comprobante-detalle">
          <thead>
            <tr><th>Cant.</th><th>Descripción</th><th>Afectación</th><th className="num">Valor</th></tr>
          </thead>
          <tbody>
            {Number(c.interes) > 0 && (
              <tr>
                <td>1</td>
                <td>Intereses del préstamo {c.prestamos?.codigo}{cuota ? `, cuota N.º ${cuota}` : ''}</td>
                <td>Gravado</td>
                <td className="num">{soles(c.gravado)}</td>
              </tr>
            )}
            {Number(c.inafecto) > 0 && (
              <tr>
                <td>1</td>
                <td>Mora por atraso{cuota ? `, cuota N.º ${cuota}` : ''}</td>
                <td>Inafecto</td>
                <td className="num">{soles(c.inafecto)}</td>
              </tr>
            )}
          </tbody>
        </table>

        <dl className="comprobante-totales">
          <div><dt>Op. gravada</dt><dd>{soles(c.gravado)}</dd></div>
          <div><dt>Op. inafecta</dt><dd>{soles(c.inafecto)}</dd></div>
          <div><dt>IGV (18 %)</dt><dd>{soles(c.igv)}</dd></div>
          <div className="comprobante-total"><dt>Importe total</dt><dd>{soles(c.total)}</dd></div>
        </dl>
        <p className="chico"><strong>Son:</strong> {montoEnLetras(c.total).toUpperCase()}</p>

        <footer className="constancia-pie suave chico">
          Pago{pagos.length > 1 ? 's' : ''} {pagos.map((g) => g.codigo).join(', ')} · Préstamo {c.prestamos?.codigo}.
          {' '}La amortización de capital no es una venta y no forma parte de este comprobante: figura en la constancia de pago.
          <br />
          Representación impresa simulada de la {TITULO[c.tipo].toLowerCase()} {num}. Proyecto académico: no fue enviada a SUNAT.
        </footer>
      </article>
    </div>
  );
}
