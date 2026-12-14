import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { soles, fecha, fechaHora, METODO, numComprobante, TIPO_COMPROBANTE } from '../lib/fmt';
import { EMPRESA } from '../config/empresa';
import { SEDES } from '../config/sedes';

export default function Constancia() {
  const { id } = useParams();
  const [g, setG] = useState(null);
  const [registrador, setRegistrador] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelado = false;
    (async () => {
      const campos = `codigo, importe, fecha_pago, metodo, saldo_cuota, saldo_prestamo, created_at, registrado_por,
          cuotas(numero, monto, fecha_vencimiento),
          prestamos(codigo, total_a_pagar, plazo_meses, clientes(nombre_mostrar, tipo, dni, ruc, sede))`;
      const extra = 'es_adelanto, referencia, mora, adelantos(codigo, modalidad, cuotas_despues, cuota_despues, ahorro_intereses)';
      // interés, capital y comprobante: 31_comprobantes.sql
      let { data, error: e } = await supabase.from('pagos')
        .select(`${campos}, ${extra}, interes, capital, comprobante_pagos(comprobantes(id, tipo, serie, numero))`)
        .eq('id', id).single();
      if (e && e.code !== 'PGRST116') ({ data, error: e } = await supabase.from('pagos')
        .select(`${campos}, ${extra}`).eq('id', id).single());
      // sin 20_mora_y_extrajudicial.sql no existe la columna mora
      if (e && e.code !== 'PGRST116') ({ data, error: e } = await supabase.from('pagos')
        .select(`${campos}, es_adelanto, referencia, adelantos(codigo, modalidad, cuotas_despues, cuota_despues, ahorro_intereses)`)
        .eq('id', id).single());
      // sin 08_pago_adelantado.sql la constancia sale como antes
      if (e && e.code !== 'PGRST116') ({ data, error: e } = await supabase.from('pagos').select(campos).eq('id', id).single());
      if (cancelado) return;
      if (e) return setError('No se encontró el pago.');
      setG(data);

      // La tabla perfiles no es visible para todos los roles: se pide solo el nombre
      // (función de supabase/04_sedes_tcea_limite.sql; si falta, la constancia sale sin nombre)
      if (!data.registrado_por) return;
      const { data: nombre } = await supabase.rpc('nombre_usuario', { p_id: data.registrado_por });
      if (!cancelado) setRegistrador(nombre || '');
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
  if (!g) return <div className="estado-pantalla">Cargando…</div>;

  const cli = g.prestamos?.clientes;
  const ad = g.es_adelanto ? g.adelantos?.[0] : null;
  const sede = SEDES.find((s) => s.slug === cli?.sede);
  // pago_id es único en comprobante_pagos: PostgREST puede devolver objeto o lista
  const cp = g.comprobante_pagos;
  const comp = (Array.isArray(cp) ? cp[0] : cp)?.comprobantes;
  const desglose = g.interes != null && !g.es_adelanto;

  return (
    <div className="pagina">
      <div className="acciones no-imprimir" style={{ marginTop: 0, marginBottom: '1rem' }}>
        <button className="btn btn-auto" onClick={() => window.print()}>Imprimir constancia</button>
        {comp && (
          <Link className="btn btn-sec btn-auto" to={`/comprobantes/${comp.id}`}>
            Ver {TIPO_COMPROBANTE[comp.tipo].toLowerCase()} {numComprobante(comp)}
          </Link>
        )}
        <Link className="btn btn-sec btn-auto" to="/pagos">Volver</Link>
      </div>

      <article className="constancia">
        <header className="constancia-cab">
          <div>
            <strong className="constancia-marca">Nexo</strong>
            <div className="suave chico">{EMPRESA.razonSocial} · RUC {EMPRESA.ruc}</div>
            <div className="suave chico">{EMPRESA.domicilio}</div>
            {sede && <div className="suave chico">Sede {sede.ciudad}: {sede.direccion}</div>}
          </div>
          <div className="constancia-num">
            <span className="suave chico">{g.es_adelanto ? 'Constancia de pago adelantado' : 'Constancia de pago'}</span>
            <strong>{g.codigo}</strong>
          </div>
        </header>

        <dl className="constancia-datos">
          <div><dt>Cliente</dt><dd>{cli?.nombre_mostrar}</dd></div>
          <div><dt>Documento</dt><dd>{cli?.tipo === 'juridica' ? `RUC ${cli?.ruc}` : `DNI ${cli?.dni}`}</dd></div>
          <div><dt>Préstamo</dt><dd>{g.prestamos?.codigo}</dd></div>
          {g.es_adelanto ? (
            <div><dt>Tipo</dt><dd>
              {ad?.modalidad === 'total' ? 'Cancelación anticipada del préstamo'
                : ad?.modalidad === 'reducir_plazo' ? 'Adelanto con reducción del plazo'
                : 'Adelanto con reducción de la cuota'}
              {ad && ` (${ad.codigo})`}
            </dd></div>
          ) : (
            <div><dt>Cuota</dt><dd>N.º {g.cuotas?.numero} de {g.prestamos?.plazo_meses} (vence {fecha(g.cuotas?.fecha_vencimiento)})</dd></div>
          )}
          <div><dt>Fecha de pago</dt><dd>{fecha(g.fecha_pago)}</dd></div>
          <div><dt>Medio de pago</dt><dd>{METODO[g.metodo]}{g.referencia && <> · Op. {g.referencia}</>}</dd></div>
        </dl>

        <div className="constancia-importe">
          <span>Importe pagado</span>
          <strong>{soles(Number(g.importe) + Number(g.mora || 0))}</strong>
        </div>
        {desglose ? (
          <dl className="constancia-datos">
            <div><dt>Mora por atraso</dt><dd>{soles(g.mora || 0)}</dd></div>
            <div><dt>Interés (incluye IGV)</dt><dd>{soles(g.interes)}</dd></div>
            <div><dt>Amortización de capital</dt><dd>{soles(g.capital)}</dd></div>
            <div><dt>Comprobante</dt><dd>
              {comp ? `${TIPO_COMPROBANTE[comp.tipo]} ${numComprobante(comp)}` : 'No corresponde (solo capital)'}
            </dd></div>
          </dl>
        ) : Number(g.mora) > 0 && (
          <dl className="constancia-datos">
            <div><dt>A la cuota</dt><dd>{soles(g.importe)}</dd></div>
            <div><dt>Mora por atraso</dt><dd>{soles(g.mora)}</dd></div>
          </dl>
        )}

        <dl className="constancia-datos">
          {ad ? (
            <>
              <div><dt>Ahorro en intereses</dt><dd>{soles(ad.ahorro_intereses)}</dd></div>
              {ad.modalidad !== 'total' && (
                <div><dt>Nuevo cronograma</dt><dd>{ad.cuotas_despues} cuotas de {soles(ad.cuota_despues)}</dd></div>
              )}
            </>
          ) : (
            <div><dt>Saldo de la cuota</dt><dd>{soles(g.saldo_cuota)}</dd></div>
          )}
          <div><dt>Saldo del préstamo</dt><dd>{soles(g.saldo_prestamo)}</dd></div>
        </dl>

        <footer className="constancia-pie suave chico">
          Registrado el {fechaHora(g.created_at)}{registrador ? ` por ${registrador}` : ''}.
          Documento sin valor tributario{comp ? `: el comprobante de pago es la ${TIPO_COMPROBANTE[comp.tipo].toLowerCase()} ${numComprobante(comp)}` : ''}.
        </footer>
      </article>
    </div>
  );
}