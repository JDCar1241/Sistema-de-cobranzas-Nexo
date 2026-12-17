import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useSedes, nombreSede } from '../lib/sedes';
import { soles, fecha, fechaLarga, pct, tceaDeMensual } from '../lib/fmt';
import { montoEnLetras } from '../lib/letras';
import { EMPRESA, empresaCompleta } from '../config/empresa';
import { MORA_DIARIA_PCT } from '../lib/simulador';

// Un dato que falta sale como línea en blanco para llenar a mano
const Dato = ({ v, ancho = '14em' }) =>
  v ? <strong>{v}</strong> : <span className="contrato-blanco" style={{ minWidth: ancho }} />;

const redondear = (n) => Math.round(n * 100) / 100;

// Vista previa antes de registrar (/prestamos/contrato-previo?cliente=…&monto=…&plazo=…&fecha=…):
// mismas condiciones y cronograma que se registrarían, sin N.º de contrato todavía.
async function cargarBorrador(params) {
  const clienteId = params.get('cliente');
  const monto = Number(params.get('monto'));
  const plazo = Number(params.get('plazo'));
  const fechaIni = params.get('fecha');
  const [{ data: c }, { data: cs, error: e }, { data: t }] = await Promise.all([
    supabase.from('clientes').select('*, representantes(dni, nombres, apellidos)').eq('id', clienteId).maybeSingle(),
    supabase.rpc('simular_prestamo', { p_monto: monto, p_plazo: plazo, p_fecha: fechaIni }),
    supabase.from('configuracion').select('valor').eq('clave', 'tasa_interes_pct').maybeSingle(),
  ]);
  // Cliente de otra sede: sus datos los da la base (34_prestamos_otras_sedes.sql)
  const cli = c ?? (await supabase.rpc('cliente_para_prestamo', { p_cliente_id: clienteId })).data;
  if (!cli || e || !cs?.length) return null;
  const total = redondear(cs.reduce((s, q) => s + Number(q.monto), 0));
  const condiciones = { cuotas: cs, monto_interes: redondear(total - monto), total_a_pagar: total };
  return {
    cli,
    firmado: condiciones,
    p: {
      id: null, codigo: null, cliente_id: cli.id, monto_capital: monto,
      tasa_interes_pct: Number(t?.valor ?? 30), fecha_otorgamiento: fechaIni, ...condiciones,
    },
  };
}

export default function Contrato() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const borrador = !id;
  const sedes = useSedes();
  const [p, setP] = useState(null);
  const [cli, setCli] = useState(null);
  const [cuotasVigentes, setCuotas] = useState([]);
  const [firmado, setFirmado] = useState(null);
  const [moraPct, setMoraPct] = useState(MORA_DIARIA_PCT);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelado = false;
    (async () => {
      if (borrador) {
        const [b, { data: m }] = await Promise.all([
          cargarBorrador(params),
          supabase.from('configuracion').select('valor').eq('clave', 'mora_diaria_pct').maybeSingle(),
        ]);
        if (cancelado) return;
        if (!b) return setError('No se pudo armar el contrato: revisa el cliente, el monto, las cuotas y la fecha.');
        setP(b.p);
        setCli(b.cli);
        setFirmado(b.firmado);
        if (m?.valor != null) setMoraPct(Number(m.valor));
        return;
      }
      const { data: pr, error: e } = await supabase.from('v_prestamos').select('*').eq('id', id).single();
      if (cancelado) return;
      if (e) return setError('No se encontró el préstamo.');
      const [{ data: c }, { data: cs }, { data: f }, { data: m }] = await Promise.all([
        supabase.from('clientes').select('*, representantes(dni, nombres, apellidos)').eq('id', pr.cliente_id).single(),
        supabase.from('cuotas').select('numero, fecha_vencimiento, monto').eq('prestamo_id', id).order('numero'),
        supabase.from('prestamos').select('contrato').eq('id', id).single(),
        supabase.from('configuracion').select('valor').eq('clave', 'mora_diaria_pct').maybeSingle(),
      ]);
      if (cancelado) return;
      setP(pr);
      setCli(c);
      setCuotas(cs || []);
      setFirmado(f?.contrato || null);
      if (m?.valor != null) setMoraPct(Number(m.valor));
    })();
    return () => { cancelado = true; };
  }, [id, borrador, params]);

  // "Descargar PDF" (?pdf=1): abre la ventana de impresión para guardarlo como PDF
  const listo = !!(p && cli);
  useEffect(() => {
    if (!listo || params.get('pdf') !== '1') return;
    const t = setTimeout(() => window.print(), 400);
    return () => clearTimeout(t);
  }, [listo, params]);

  if (error) {
    return (
      <div className="pagina">
        <div className="alerta alerta-error" role="alert">{error}</div>
        <Link className="btn btn-sec btn-auto" to={borrador ? '/prestamos/nuevo' : '/prestamos'}>
          {borrador ? 'Volver a registrar préstamo' : 'Volver a préstamos'}
        </Link>
      </div>
    );
  }
  if (!p || !cli) return <div className="estado-pantalla">Cargando…</div>;

  const esEmpresa = cli.tipo === 'juridica';
  // Las cláusulas desde la octava se numeran solas (la empresa tiene dos más: aval y vencimiento anticipado)
  const ORDINALES = ['Octava', 'Novena', 'Décima', 'Undécima', 'Duodécima', 'Decimotercera'];
  let siguiente = 0;
  const orden = () => ORDINALES[siguiente++];
  const rep = cli.representantes;
  const ciudad = cli.sede ? nombreSede(sedes, cli.sede) : '';
  // la tasa exacta del contrato (49): la columna solo tiene 2 decimales (2,21 % daría una TCEA de 29,99 %)
  const tasaMensual = Number(firmado?.tasa_mensual ?? p.tasa_interes_pct);
  const tcea = tceaDeMensual(tasaMensual);
  // Condiciones firmadas: un adelanto posterior cambia el cronograma vigente,
  // pero el contrato muestra lo que se firmó.
  const cuotas = firmado?.cuotas || cuotasVigentes;
  const interes = firmado ? firmado.monto_interes : p.monto_interes;
  const total = firmado ? firmado.total_a_pagar : p.total_a_pagar;
  const cuotaFija = cuotas[0] ? Number(cuotas[0].monto) : 0;
  const ultima = cuotas.length ? Number(cuotas[cuotas.length - 1].monto) : 0;
  const n = cuotas.length;

  return (
    <div className="pagina">
      <div className="acciones no-imprimir" style={{ marginTop: 0, marginBottom: '1rem' }}>
        <button className="btn btn-auto" onClick={() => window.print()}>Imprimir contrato</button>
        {borrador
          ? <button className="btn btn-sec btn-auto" onClick={() => window.close()}>Cerrar</button>
          : <Link className="btn btn-sec btn-auto" to={`/prestamos/${p.id}`}>Volver al préstamo</Link>}
      </div>

      {borrador && (
        <div className="alerta alerta-aviso no-imprimir">
          <strong>Vista previa:</strong> el préstamo todavía no está registrado. El N.º de contrato se asigna al
          registrarlo (queda en blanco para llenarlo a mano). Si cambias el monto, las cuotas o la fecha, vuelve a
          abrir el contrato.
        </div>
      )}

      <div className="alerta alerta-aviso no-imprimir">
        <strong>Modelo de contrato.</strong> Antes de usarlo con clientes reales, haz que un abogado revise el texto
        y confirma que la TCEA no supera la tasa máxima que fija el BCRP para préstamos fuera del sistema financiero.
        {!empresaCompleta() && (
          <> Faltan datos de la empresa: complétalos en <code>frontend/src/config/empresa.js</code> o
            llénalos a mano en las líneas en blanco.</>
        )}
      </div>

      {!firmado && (
        <div className="alerta alerta-aviso no-imprimir">
          Este préstamo tuvo un pago adelantado antes de que el sistema guardara las condiciones firmadas: el
          cronograma que ves es el vigente, no el original.
        </div>
      )}

      <article className="contrato">
        <h1>Contrato de mutuo dinerario con intereses</h1>
        <p className="contrato-num">N.º <Dato v={p.codigo} ancho="8em" /></p>

        <p>
          Conste por el presente documento el contrato de mutuo dinerario que celebran, de una parte,{' '}
          <Dato v={EMPRESA.razonSocial} ancho="16em" />, con RUC N.º <Dato v={EMPRESA.ruc} ancho="8em" />, con domicilio
          en <Dato v={EMPRESA.domicilio} ancho="20em" />, debidamente representada por{' '}
          <Dato v={EMPRESA.representante} />, identificado con DNI N.º <Dato v={EMPRESA.dniRepresentante} ancho="6em" />,
          según poderes inscritos en la Partida Electrónica N.º <Dato v={EMPRESA.partidaRepresentante} ancho="7em" /> del
          Registro de Personas Jurídicas, a quien en adelante se denominará <strong>EL MUTUANTE</strong>; y de la otra parte,{' '}
          {esEmpresa ? (
            <>
              <strong>{cli.razon_social}</strong>, con RUC N.º <strong>{cli.ruc}</strong>, con domicilio
              en <Dato v={cli.direccion} ancho="20em" />, debidamente representada
              por <strong>{rep ? `${rep.nombres} ${rep.apellidos}` : ''}</strong>, identificado con DNI
              N.º <strong>{rep?.dni}</strong>, según poderes inscritos en la Partida Electrónica
              N.º <Dato ancho="7em" /> del Registro de Personas Jurídicas, a quien en adelante se
              denominará <strong>EL MUTUATARIO</strong>; y, en calidad de aval, el mismo{' '}
              <strong>{rep ? `${rep.nombres} ${rep.apellidos}` : ''}</strong>, identificado con DNI N.º{' '}
              <strong>{rep?.dni}</strong>, por derecho propio, con domicilio en <Dato ancho="20em" />, a quien en adelante
              se denominará <strong>EL AVAL</strong>
            </>
          ) : (
            <>
              <strong>{cli.nombres} {cli.apellidos}</strong>, identificado con DNI N.º <strong>{cli.dni}</strong>, con
              domicilio en <Dato v={cli.direccion} ancho="20em" />
            </>
          )}
          {!esEmpresa && <>, a quien en adelante se denominará <strong>EL MUTUATARIO</strong></>}; en los términos y
          condiciones siguientes:
        </p>

        <h2>Primera: objeto</h2>
        <p>
          Por el presente contrato, EL MUTUANTE entrega en mutuo a EL MUTUATARIO la suma
          de <strong>{soles(p.monto_capital)}</strong> ({montoEnLetras(p.monto_capital)}), y EL MUTUATARIO se obliga a
          devolverla junto con los intereses pactados, en la forma y plazos establecidos en este contrato, conforme a
          los artículos 1648 y siguientes del Código Civil.
        </p>

        <h2>Segunda: entrega del dinero</h2>
        <p>
          EL MUTUATARIO declara haber recibido de EL MUTUANTE la suma indicada en la cláusula primera el{' '}
          {fechaLarga(p.fecha_otorgamiento)}, a la firma del presente contrato, el cual sirve como constancia de su entrega.
        </p>

        <h2>Tercera: intereses</h2>
        <p>
          Las partes pactan una tasa de interés efectiva de <strong>{pct(tasaMensual)}</strong> por cada periodo de 30
          días, equivalente a una Tasa de Costo Efectivo Anual (TCEA) de <strong>{pct(tcea)}</strong>, sobre la base de
          un año de 360 días.
          El interés total asciende a <strong>{soles(interes)}</strong>, por lo que el monto total a devolver
          es de <strong>{soles(total)}</strong> ({montoEnLetras(total)}). La TCEA comprende la totalidad
          de los intereses; el préstamo no tiene comisiones ni gastos adicionales.
        </p>

        <h2>Cuarta: forma de pago</h2>
        <p>
          EL MUTUATARIO pagará el monto total en <strong>{n} {n === 1 ? 'cuota' : 'cuotas'}</strong>
          {n > 1 && <> de <strong>{soles(cuotaFija)}</strong> cada una</>}
          {n > 1 && ultima !== cuotaFija && <>, salvo la última, de {soles(ultima)} por ajuste de redondeo</>}
          {n === 1 && <> de <strong>{soles(ultima)}</strong></>}, con vencimientos cada 30 días contados desde la fecha de
          entrega del dinero, incluyendo dicho día, según el cronograma del Anexo 1, que forma parte del presente
          contrato. Los pagos se realizarán en las oficinas de EL MUTUANTE en efectivo, por transferencia bancaria o con Yape
          (QR de EL MUTUANTE), o con el link de pago de Mercado Pago que EL MUTUANTE envíe a EL MUTUATARIO, y por cada pago
          EL MUTUANTE entregará, por los intereses y la mora que comprenda, el comprobante de pago que
          corresponda (boleta de venta o factura). Cada cuota (interés y capital) incluye el IGV; la mora no está gravada. Cada
          pago se aplica primero a la mora, luego al interés y por último al capital de la cuota. Cada cuota puede pagarse
          en uno o varios pagos, empezando por la cuota pendiente más antigua. Los pagos en efectivo se hacen con un solo decimal, porque ya no circulan monedas de un céntimo, y siempre se redondean hacia abajo, a favor de EL MUTUATARIO: si para completar una cuota faltan menos de S/ 0.10, esa diferencia se suma a la cuota siguiente y, si es la última cuota, EL MUTUANTE la asume.
        </p>

        <h2>Quinta: pago antes del vencimiento</h2>
        <p>
          EL MUTUATARIO puede pagar cada cuota antes de su fecha de vencimiento, sin penalidad. Los pagos se aplican
          cuota por cuota: no se reciben pagos que cubran varias cuotas a la vez.
        </p>

        <h2>Sexta: mora por atraso</h2>
        <p>
          Si una cuota no se paga en su fecha de vencimiento, desde el día siguiente se genera una mora de{' '}
          <strong>{pct(moraPct)} diario</strong> sobre lo que falta pagar de esa cuota más la mora ya acumulada, hasta que
          se pague por completo{cuotaFija > 0 && (() => {
            const d1 = Math.round(cuotaFija * moraPct) / 100;
            const d2 = Math.round((cuotaFija + d1) * moraPct) / 100;
            return <> (por ejemplo, en una cuota de {soles(cuotaFija)}: {soles(d1)} el primer día de atraso y {soles(d2)} el
              segundo, calculado sobre {soles(cuotaFija + d1)})</>;
          })()}. La mora se paga junto con la cuota: todo pago se aplica primero a la mora y el resto a la
          cuota, y la cuota no se da por cancelada mientras tenga mora pendiente. Si EL MUTUATARIO amortiza una parte de
          una cuota vencida, la mora se detiene hasta la fecha de vencimiento de la cuota siguiente del cronograma; desde
          el día posterior vuelve a aplicarse sobre lo que quede por pagar de la cuota.
        </p>

        <h2>Séptima: cobranza judicial</h2>
        <p>
          Si pasan 360 días sin pagos desde el último pago o desde el vencimiento de la cuota impaga más antigua, lo que
          ocurra después, el préstamo pasa a cobranza judicial el día 360. Desde ese momento ya no se reciben pagos por los
          medios de la cláusula cuarta, y EL MUTUANTE podrá exigir el saldo adeudado más la mora por la vía judicial.
        </p>

        {esEmpresa && (
          <>
            <h2>{orden()}: aval solidario</h2>
            <p>
              EL AVAL se constituye en fiador solidario de EL MUTUATARIO y garantiza con su patrimonio personal el pago
              total del préstamo, sus intereses y la mora, conforme a los artículos 1868 y siguientes del Código Civil.
              EL AVAL renuncia al beneficio de excusión, por lo que EL MUTUANTE podrá exigirle el pago directamente, sin
              necesidad de dirigirse primero contra EL MUTUATARIO. Esta garantía se mantiene aunque EL MUTUATARIO sea
              dado de baja, se disuelva o se liquide, y aunque EL AVAL deje de ser su representante.
            </p>

            <h2>{orden()}: vencimiento anticipado</h2>
            <p>
              Si EL MUTUATARIO es dado de baja en el Registro Único de Contribuyentes de la SUNAT, se disuelve o entra en
              liquidación o insolvencia, deberá comunicarlo por escrito a EL MUTUANTE en un plazo de cinco días. En
              cualquiera de esos casos, el préstamo vence de forma anticipada y EL MUTUANTE podrá exigir de inmediato, a
              EL MUTUATARIO o a EL AVAL, el saldo total adeudado más la mora que corresponda.
            </p>
          </>
        )}

        <h2>{orden()}: domicilios</h2>
        <p>
          Las partes señalan como sus domicilios los indicados en la introducción de este contrato, donde se tendrán por
          válidamente realizadas todas las comunicaciones. Cualquier cambio de domicilio deberá comunicarse por escrito
          a la otra parte para que surta efecto.
        </p>

        <h2>{orden()}: datos personales</h2>
        <p>
          EL MUTUATARIO{esEmpresa && ' y EL AVAL'} {esEmpresa ? 'autorizan' : 'autoriza'} a EL MUTUANTE a tratar sus datos personales únicamente para la gestión y cobranza del
          presente préstamo, conforme a la Ley N.º 29733, Ley de Protección de Datos Personales.
        </p>

        <h2>{orden()}: jurisdicción</h2>
        <p>
          Para cualquier controversia derivada del presente contrato, las partes se someten a la competencia de los
          jueces y tribunales de <Dato v={ciudad} ancho="8em" />.
        </p>

        <p>
          En señal de conformidad, las partes firman el presente contrato en dos ejemplares de igual valor, en la ciudad
          de <Dato v={ciudad} ancho="8em" />, el {fechaLarga(p.fecha_otorgamiento)}.
        </p>

        <div className="contrato-firmas">
          <div className="firma">
            <div className="firma-linea" />
            <strong>EL MUTUANTE</strong>
            <span>{EMPRESA.razonSocial || 'Razón social: ____________________'}</span>
            <span>{EMPRESA.representante || 'Representante: __________________'}</span>
            <span>DNI {EMPRESA.dniRepresentante || '____________'}</span>
          </div>
          <div className="firma">
            <div className="firma-linea" />
            <strong>EL MUTUATARIO</strong>
            {esEmpresa ? (
              <>
                <span>{cli.razon_social}</span>
                <span>{rep ? `${rep.nombres} ${rep.apellidos}` : ''}</span>
                <span>DNI {rep?.dni}</span>
              </>
            ) : (
              <>
                <span>{cli.nombres} {cli.apellidos}</span>
                <span>DNI {cli.dni}</span>
              </>
            )}
            {!esEmpresa && <div className="firma-huella">Huella</div>}
          </div>
          {esEmpresa && (
            <div className="firma">
              <div className="firma-linea" />
              <strong>EL AVAL</strong>
              <span>{rep ? `${rep.nombres} ${rep.apellidos}` : ''}</span>
              <span>DNI {rep?.dni}</span>
              <div className="firma-huella">Huella</div>
            </div>
          )}
        </div>

        <section className="contrato-anexo">
          <h2>Anexo 1: cronograma de pagos{p.codigo && ` · ${p.codigo}`}</h2>
          <p className="chico">
            Capital {soles(p.monto_capital)} · Tasa {pct(tasaMensual)} mensual · TCEA {pct(tcea)} · Interés {soles(interes)} · Total{' '}
            {soles(total)}
          </p>
          <table className="tabla">
            <thead><tr><th>Cuota</th><th>Vence</th><th>Monto</th></tr></thead>
            <tbody>
              {cuotas.map((c) => (
                <tr key={c.numero}><td>{c.numero}</td><td>{fecha(c.fecha_vencimiento)}</td><td>{soles(c.monto)}</td></tr>
              ))}
            </tbody>
            <tfoot>
              <tr><th colSpan="2">Total</th><th>{soles(total)}</th></tr>
            </tfoot>
          </table>
        </section>
      </article>
    </div>
  );
}
