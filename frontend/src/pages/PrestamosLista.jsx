import { useEffect, useRef, useState } from 'react';
import { useTiempoReal } from '../lib/useTiempoReal';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useRol } from '../lib/useRol';
import { useAuth } from '../context/AuthContext.jsx';
import { soles, fecha, hoyLima, estadoTexto } from '../lib/fmt';
import { colorVencimiento, TEXTO_COLOR, finDeMes } from '../lib/semaforo';
import LeyendaColores from '../components/LeyendaColores.jsx';
import { useSedes, useVeTodas, nombreSede } from '../lib/sedes';
import SelectorSede from '../components/SelectorSede.jsx';

// Dos franjas de filtros que se combinan:
//  - Periodo: "Este mes" (cuota pendiente que vence este mes o ya venció) o "Todos".
//  - Estado: por cobrar (vigentes y morosos), vigentes, morosos, pagados o judiciales.
// "Por cobrar" nunca muestra los pagados ni los de cobranza judicial (requerimiento 1): se
// ven solo al pedirlos con su filtro o al buscarlos por cliente o código.
//  - Vencimiento (solo para lo que se cobra): este mes o cualquier mes.
// Los valores ('todos', 'mes'…) no cambian: los usan los enlaces (?estado=…, ?periodo=…)
const PERIODOS = [
  ['mes', 'Vencen este mes'],
  ['todos', 'Cualquier mes'],
];
const ESTADOS = [
  ['todos', 'Por cobrar'],
  ['vigente', 'Vigentes'],
  ['vencido', 'Morosos'],
  ['cancelado', 'Pagados'],
  ['extrajudicial', 'Judiciales'],
];
// Pagados y judiciales ya no tienen vencimientos del mes: se listan sin filtro de periodo
const SIN_PERIODO = ['cancelado', 'extrajudicial'];
const POR_PAGINA = 50;

const CAMPOS = 'id, codigo, cliente_id, cliente, sede, monto_capital, total_a_pagar, saldo_pendiente, plazo_meses, fecha_otorgamiento, estado_actual, cuotas_vencidas, saldo_vencido, primer_vencimiento_pendiente';
// columnas de 20_mora_y_extrajudicial.sql (si aún no se ejecutó, la lista sale sin ellas)
const CAMPOS_MORA = ', mora_pendiente, fecha_extrajudicial';

// enInicio: la misma lista, dentro del Inicio (sin la cabecera de la página)
export default function PrestamosLista({ enInicio = false }) {
  const rol = useRol();
  const puedeCobrar = ['administrador', 'asesor'].includes(rol);   // también préstamos de otras sedes (32)
  const puedeRegistrar = ['administrador', 'asesor'].includes(rol);
  const [params] = useSearchParams();
  const veTodas = useVeTodas();
  // Requisito 1: la lista es de la sede del usuario. Un préstamo de otra sede que
  // otorgó o cobró (34 y 32) no entra en su lista: sale solo al buscarlo, en "De otras sedes".
  const { perfil } = useAuth();
  const miSede = veTodas ? null : perfil?.sede || null;
  const sedes = useSedes();
  const [sede, setSede] = useState(params.get('sede') || '');

  const [q, setQ] = useState('');
  // ?estado=vencido (desde Indicadores) abre todos los vencidos, de cualquier mes
  const estadoUrl = ESTADOS.some(([v]) => v === params.get('estado')) ? params.get('estado') : '';
  const [periodo, setPeriodo] = useState(
    PERIODOS.some(([v]) => v === params.get('periodo')) ? params.get('periodo') : (estadoUrl ? 'todos' : 'mes')
  );
  const [estado, setEstado] = useState(estadoUrl || 'todos');
  const usaPeriodo = !SIN_PERIODO.includes(estado);
  const [pagina, setPagina] = useState(0);
  const [total, setTotal] = useState(0);
  const [filas, setFilas] = useState([]);
  // Próxima cuota por pagar de cada préstamo, con su mora (v_cuotas)
  const [proxima, setProxima] = useState({});
  const [otras, setOtras] = useState([]);   // al buscar: préstamos de otras sedes (solo para verlos)
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);   // sube cuando llega un cambio en tiempo real
  const ultimaVersion = useRef(0);
  useTiempoReal(['pagos', 'prestamos'], () => setVersion((v) => v + 1));

  useEffect(() => {
    let cancelado = false;
    const silencioso = version !== ultimaVersion.current;   // sin parpadeo al actualizar solo
    ultimaVersion.current = version;
    const t = setTimeout(async () => {
      if (!silencioso) setCargando(true);
      setError('');

      // Un número busca también por DNI o RUC del cliente (clientes que el usuario ve)
      const texto = q.replace(/[%*,()]/g, ' ').trim();
      let idsDoc = [];
      if (/^\d{3,11}$/.test(texto)) {
        const { data: cs } = await supabase.from('clientes').select('id')
          .or(`dni.ilike.*${texto}*,ruc.ilike.*${texto}*`).limit(50);
        idsDoc = (cs || []).map((c) => c.id);
      }

      const armar = (campos) => {
        let consulta = supabase
          .from('v_prestamos')
          .select(campos, { count: 'exact' })
          .range(pagina * POR_PAGINA, pagina * POR_PAGINA + POR_PAGINA - 1);

        if (texto) {
          // Al buscar se encuentran todos, también los pagados y los extrajudiciales
          consulta = consulta.or(`codigo.ilike.*${texto}*,cliente.ilike.*${texto}*`
            + (idsDoc.length ? `,cliente_id.in.(${idsDoc.join(',')})` : ''));
        } else {
          consulta = estado === 'todos'
            ? consulta.in('estado_actual', ['vigente', 'vencido'])
            : consulta.eq('estado_actual', estado);
          // Un vencido siempre tiene una cuota pendiente de antes de fin de mes
          if (periodo === 'mes' && usaPeriodo) consulta = consulta.lte('primer_vencimiento_pendiente', finDeMes(hoyLima()));
        }
        if (sede) consulta = consulta.eq('sede', sede);
        if (miSede) consulta = consulta.eq('sede', miSede);

        // En la vista del mes, primero lo más urgente; en las demás, lo más reciente
        consulta = periodo === 'mes' && usaPeriodo && !texto
          ? consulta.order('primer_vencimiento_pendiente', { ascending: true })
          : consulta.order('created_at', { ascending: false });
        return consulta.order('id');   // orden estable entre páginas
      };

      // Quien solo ve su sede también encuentra, al buscar, préstamos de otras sedes
      // (24_mora_pausa_y_otras_sedes.sql; por DNI o RUC desde 52); si la función aún no existe, no se muestran
      const otrasSedes = texto.length >= 2 && !veTodas
        ? supabase.rpc('buscar_prestamos_otras_sedes', { p_texto: texto })
        : Promise.resolve({ data: [] });

      let [{ data, error: e, count }, { data: deOtras }] = await Promise.all([armar(CAMPOS + CAMPOS_MORA), otrasSedes]);
      if (e) ({ data, error: e, count } = await armar(CAMPOS));
      if (cancelado) return;
      // un préstamo de otra sede que el usuario ya cobró sale en su lista: no se repite (32)
      const propios = new Set((data || []).map((p) => p.id));
      setOtras(pagina === 0 ? (deOtras || []).filter((p) => !propios.has(p.id)) : []);
      if (e) setError('No se pudieron cargar los préstamos.');
      else {
        setFilas(data);
        setTotal(count ?? data.length);
        const ids = data.filter((p) => p.estado_actual !== 'cancelado').map((p) => p.id);
        const { data: qs } = ids.length
          ? await supabase.from('v_cuotas').select('prestamo_id, numero, monto, saldo, mora')
            .in('prestamo_id', ids).gt('saldo', 0).order('numero')
          : { data: [] };
        if (cancelado) return;
        const porPrestamo = {};
        (qs || []).forEach((c) => { porPrestamo[c.prestamo_id] ||= c; });
        setProxima(porPrestamo);
        // Si un pago sacó préstamos de la lista y la página quedó vacía, vuelve a la anterior
        if (!data.length && pagina > 0) setPagina((n) => n - 1);
      }
      setCargando(false);
    }, 300);
    return () => { cancelado = true; clearTimeout(t); };
  }, [q, periodo, estado, sede, pagina, version, veTodas, usaPeriodo, miSede]);

  // Cambiar un filtro vuelve a la primera página
  const filtrar = (fn) => (v) => { fn(v); setPagina(0); };
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));

  const columnas = veTodas ? 10 : 9;

  return (
    <div className={enInicio ? 'seccion' : 'pagina pagina-ancha'}>
      {enInicio ? (
        <div className="seccion-cab">
          <h2>Préstamos por cobrar</h2>
          <Link className="enlace-cliente" to="/prestamos">Ver todos →</Link>
        </div>
      ) : (
        <div className="cabecera-pagina">
          <div>
            <h1>Préstamos</h1>
            <p className="suave">Montos, vencimientos y saldos.</p>
          </div>
          {puedeRegistrar && <Link className="btn btn-auto" to="/prestamos/nuevo">Registrar préstamo</Link>}
        </div>
      )}

      <div className="barra-filtros">
        <input className="buscador" type="search" placeholder="Buscar por cliente, DNI, RUC o código…"
          value={q} onChange={(e) => filtrar(setQ)(e.target.value)} aria-label="Buscar préstamo" />
        {veTodas && <SelectorSede valor={sede} onChange={filtrar(setSede)} />}
      </div>
      <div className="barra-filtros">
        <div className="grupo-filtro">
          <span className="grupo-filtro-titulo" id="filtro-estado">Estado</span>
          <div className="segmentado" role="group" aria-labelledby="filtro-estado">
            {ESTADOS.map(([valor, texto]) => (
              <button key={valor} type="button" disabled={Boolean(q)}
                className={estado === valor ? 'activo' : ''} onClick={() => filtrar(setEstado)(valor)}>
                {texto}
              </button>
            ))}
          </div>
        </div>
        {usaPeriodo && (
          <div className="grupo-filtro">
            <span className="grupo-filtro-titulo" id="filtro-periodo">Vencimiento</span>
            <div className="segmentado" role="group" aria-labelledby="filtro-periodo">
              {PERIODOS.map(([valor, texto]) => (
                <button key={valor} type="button" disabled={Boolean(q)}
                  className={periodo === valor ? 'activo' : ''} onClick={() => filtrar(setPeriodo)(valor)}>
                  {texto}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <p className="suave chico">
        {q
          ? 'La búsqueda encuentra préstamos en cualquier estado, también los pagados y los de cobranza judicial.'
          : estado === 'cancelado'
          ? `Préstamos pagados por completo${veTodas && !sede ? '' : ' de la sede'}, del más reciente al más antiguo.`
          : estado === 'extrajudicial'
          ? `Préstamos en cobranza judicial (360 días sin pagos)${veTodas && !sede ? '' : ' de la sede'}: ya no reciben pagos.`
          : `${{ todos: 'Por cobrar: vigentes y morosos', vigente: 'Vigentes: al día en sus pagos', vencido: 'Morosos: con alguna cuota vencida sin pagar' }[estado]}${veTodas && !sede ? '' : ' de la sede'}${periodo === 'mes' ? ', con una cuota que vence este mes o que ya venció' : ', de cualquier mes'}. Los pagados y los judiciales se ven con su filtro o al buscarlos.`}
      </p>
      <LeyendaColores />

      {error && <div className="alerta alerta-error" role="alert">{error}</div>}

      <div className="tabla-wrap">
        <table className="tabla">
          <thead>
            <tr>
              <th>Código</th><th>Cliente</th>{veTodas && <th>Sede</th>}<th>Otorgado</th><th>Capital</th>
              <th>Total</th><th>Cuota a pagar</th><th>Saldo</th><th>Próx. vencimiento</th><th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {cargando && <tr><td colSpan={columnas} className="tabla-vacia">Cargando…</td></tr>}
            {!cargando && filas.length === 0 && otras.length === 0 && (
              <tr><td colSpan={columnas} className="tabla-vacia">
                {q ? 'No hay préstamos que coincidan con la búsqueda.'
                  : estado === 'cancelado' ? 'Aún no hay préstamos pagados.'
                  : estado === 'extrajudicial' ? 'No hay préstamos en cobranza judicial.'
                  : periodo === 'mes' ? 'No hay préstamos con ese filtro que venzan este mes.'
                  : estado !== 'todos' || sede ? 'No hay préstamos con ese filtro.' : 'No hay préstamos por cobrar.'}
              </td></tr>
            )}
            {!cargando && filas.map((p) => {
              const color = colorVencimiento(p.primer_vencimiento_pendiente, p.estado_actual !== 'cancelado');
              return (
              <tr key={p.id} className={`fila-${color}${p.estado_actual === 'cancelado' ? ' fila-pagada' : ''}`}>
                <td><Link className="enlace-cliente" to={`/prestamos/${p.id}`}><strong>{p.codigo}</strong></Link></td>
                <td><Link className="enlace-cliente" to={`/clientes/${p.cliente_id}`}>{p.cliente}</Link></td>
                {veTodas && <td>{nombreSede(sedes, p.sede)}</td>}
                <td>
                  {fecha(p.fecha_otorgamiento)}
                  <div className="suave chico">{p.plazo_meses} cuotas</div>
                </td>
                <td>{soles(p.monto_capital)}</td>
                <td>{soles(p.total_a_pagar)}</td>
                <td><CuotaAPagar c={proxima[p.id]} /></td>
                <td>
                  {soles(p.saldo_pendiente)}
                  {Number(p.mora_pendiente) > 0 && (
                    <div className="txt-error chico">Mora {soles(p.mora_pendiente)}</div>
                  )}
                </td>
                <td>
                  {p.estado_actual === 'cancelado' ? '—' : fecha(p.primer_vencimiento_pendiente)}
                  {TEXTO_COLOR[color] && color !== 'rojo' && <div><span className={`etiqueta-color etiqueta-${color}`}>{TEXTO_COLOR[color]}</span></div>}
                </td>
                <td>
                  <span className={`badge badge-${p.estado_actual}`}>{estadoTexto(p.estado_actual)}</span>
                  {p.estado_actual === 'vencido' && (
                    <div className="suave chico">{p.cuotas_vencidas} cuota(s)</div>
                  )}
                  {p.estado_actual === 'extrajudicial' && (
                    <div className="suave chico">desde {fecha(p.fecha_extrajudicial)}</div>
                  )}
                  {puedeCobrar && ['vigente', 'vencido'].includes(p.estado_actual) && (
                    <div><Link className="enlace-cliente chico" to="/pagos" state={{ prestamoId: p.id }}>Cobrar cuota</Link></div>
                  )}
                </td>
              </tr>
              );
            })}
            {!cargando && otras.length > 0 && (
              <tr className="fila-separador">
                <td colSpan={columnas}>
                  <strong>De otras sedes</strong>{' '}
                  <span className="suave chico">· coinciden con la búsqueda; el detalle se ve en su sede, pero la cuota se puede cobrar aquí</span>
                </td>
              </tr>
            )}
            {!cargando && otras.map((p) => {
              const color = colorVencimiento(p.primer_vencimiento_pendiente, p.estado_actual !== 'cancelado');
              return (
                <tr key={p.id} className={`fila-${color} fila-otra-sede${p.estado_actual === 'cancelado' ? ' fila-pagada' : ''}`}>
                  <td><strong>{p.codigo}</strong></td>
                  <td>
                    {p.cliente}
                    <div><span className="badge badge-otra-sede">Sede {nombreSede(sedes, p.sede)}</span></div>
                  </td>
                  <td>
                    {fecha(p.fecha_otorgamiento)}
                    <div className="suave chico">{p.plazo_meses} cuotas</div>
                  </td>
                  <td>{soles(p.monto_capital)}</td>
                  <td>{soles(p.total_a_pagar)}</td>
                  <td>—</td>
                  <td>
                    {soles(p.saldo_pendiente)}
                    {Number(p.mora_pendiente) > 0 && <div className="txt-error chico">Mora {soles(p.mora_pendiente)}</div>}
                  </td>
                  <td>{p.estado_actual === 'cancelado' ? '—' : fecha(p.primer_vencimiento_pendiente)}</td>
                  <td>
                    <span className={`badge badge-${p.estado_actual}`}>{estadoTexto(p.estado_actual)}</span>
                    {puedeCobrar && !['cancelado', 'extrajudicial'].includes(p.estado_actual) && (
                      <div><Link className="enlace-cliente chico" to="/pagos" state={{ prestamoId: p.id }}>Cobrar cuota</Link></div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!cargando && total > POR_PAGINA && (
        <div className="paginacion">
          <button type="button" className="btn btn-sec btn-auto" disabled={pagina === 0}
            onClick={() => setPagina((n) => n - 1)}>← Anterior</button>
          <span className="suave chico">
            Página {pagina + 1} de {paginas} · {pagina * POR_PAGINA + 1}–{pagina * POR_PAGINA + filas.length} de {total} préstamos
          </span>
          <button type="button" className="btn btn-sec btn-auto" disabled={pagina + 1 >= paginas}
            onClick={() => setPagina((n) => n + 1)}>Siguiente →</button>
        </div>
      )}
    </div>
  );
}

// Lo que hay que pagar de la próxima cuota: lo que falta de la cuota más su mora
function CuotaAPagar({ c }) {
  if (!c) return '—';
  const mora = Number(c.mora || 0);
  return (
    <>
      <strong>{soles(Number(c.saldo) + mora)}</strong>
      <div className="suave chico">
        Cuota {c.numero}: {soles(Number(c.saldo) < Number(c.monto) ? c.saldo : c.monto)}
        {Number(c.saldo) < Number(c.monto) && ' (lo que falta)'}
      </div>
      {mora > 0 && <div className="txt-error chico">+ mora {soles(mora)}</div>}
    </>
  );
}
