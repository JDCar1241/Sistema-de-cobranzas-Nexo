import { useEffect, useRef, useState } from 'react';
import { useTiempoReal } from '../lib/useTiempoReal';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useRol } from '../lib/useRol';
import { soles, fecha, hoyLima, estadoTexto } from '../lib/fmt';
import { colorVencimiento, TEXTO_COLOR, finDeMes } from '../lib/semaforo';
import LeyendaColores from '../components/LeyendaColores.jsx';
import { useSedes, useVeTodas, nombreSede } from '../lib/sedes';
import SelectorSede from '../components/SelectorSede.jsx';

// "Del mes" es la vista inicial: morosos + vigentes con una cuota que vence este mes.
// Los cancelados (pagados) y los extrajudiciales no se listan: solo aparecen al
// buscarlos por nombre del cliente o código (la búsqueda encuentra todos los estados).
const FILTROS = [
  ['mes', 'Del mes'],
  ['todos', 'Todos'],
  ['vigente', 'Vigentes'],
  ['vencido', 'Vencidos'],
];

const CAMPOS = 'id, codigo, cliente_id, cliente, sede, monto_capital, total_a_pagar, saldo_pendiente, plazo_meses, fecha_otorgamiento, estado_actual, cuotas_vencidas, saldo_vencido, primer_vencimiento_pendiente';
// columnas de 20_mora_y_extrajudicial.sql (si aún no se ejecutó, la lista sale sin ellas)
const CAMPOS_MORA = ', mora_pendiente, fecha_extrajudicial';

export default function PrestamosLista() {
  const rol = useRol();
  const puedeRegistrar = ['administrador', 'asesor'].includes(rol);
  const [params] = useSearchParams();
  const veTodas = useVeTodas();
  const sedes = useSedes();
  const [sede, setSede] = useState(params.get('sede') || '');

  const [q, setQ] = useState('');
  const [estado, setEstado] = useState(
    FILTROS.some(([v]) => v === params.get('estado')) ? params.get('estado') : 'mes'
  );
  const [filas, setFilas] = useState([]);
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

      const armar = (campos) => {
        let consulta = supabase
          .from('v_prestamos')
          .select(campos)
          .limit(100);

        const texto = q.replace(/[%*,()]/g, ' ').trim();
        if (texto) {
          // Al buscar se encuentran todos, también los pagados y los extrajudiciales
          consulta = consulta.or(`codigo.ilike.*${texto}*,cliente.ilike.*${texto}*`);
        } else if (estado === 'mes') {
          consulta = consulta.or(
            `estado_actual.eq.vencido,and(estado_actual.eq.vigente,primer_vencimiento_pendiente.lte.${finDeMes(hoyLima())})`);
        } else if (estado === 'todos') {
          consulta = consulta.in('estado_actual', ['vigente', 'vencido']);
        } else {
          consulta = consulta.eq('estado_actual', estado);
        }
        if (sede) consulta = consulta.eq('sede', sede);

        // En la vista del mes, primero lo más urgente; en las demás, lo más reciente
        consulta = estado === 'mes' && !texto
          ? consulta.order('primer_vencimiento_pendiente', { ascending: true })
          : consulta.order('created_at', { ascending: false });
        return consulta;
      };

      // Quien solo ve su sede también encuentra, al buscar, préstamos de otras sedes
      // (24_mora_pausa_y_otras_sedes.sql); si la función aún no existe, no se muestran
      const texto = q.replace(/[%*,()]/g, ' ').trim();
      const otrasSedes = texto.length >= 2 && !veTodas
        ? supabase.rpc('buscar_prestamos_otras_sedes', { p_texto: texto })
        : Promise.resolve({ data: [] });

      let [{ data, error: e }, { data: deOtras }] = await Promise.all([armar(CAMPOS + CAMPOS_MORA), otrasSedes]);
      if (e) ({ data, error: e } = await armar(CAMPOS));
      if (cancelado) return;
      setOtras(deOtras || []);
      if (e) setError('No se pudieron cargar los préstamos.');
      else setFilas(data);
      setCargando(false);
    }, 300);
    return () => { cancelado = true; clearTimeout(t); };
  }, [q, estado, sede, version, veTodas]);

  const columnas = veTodas ? 9 : 8;

  return (
    <div className="pagina pagina-ancha">
      <div className="cabecera-pagina">
        <div>
          <h1>Préstamos</h1>
          <p className="suave">Montos, vencimientos y saldos.</p>
        </div>
        {puedeRegistrar && <Link className="btn btn-auto" to="/prestamos/nuevo">Registrar préstamo</Link>}
      </div>

      <div className="barra-filtros">
        <input className="buscador" type="search" placeholder="Buscar por código o cliente…"
          value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar préstamo" />
        {veTodas && <SelectorSede valor={sede} onChange={setSede} />}
        <div className="segmentado" role="group" aria-label="Filtrar por estado">
          {FILTROS.map(([valor, texto]) => (
            <button key={valor} type="button"
              className={estado === valor ? 'activo' : ''} onClick={() => setEstado(valor)}>
              {texto}
            </button>
          ))}
        </div>
      </div>

      {estado === 'mes' && !q && (
        <p className="suave chico">
          Préstamos vigentes de este mes y morosos{veTodas && !sede ? '' : ' de la sede'}. Los pagados y los de cobranza judicial aparecen solo al buscarlos por cliente o código.
        </p>
      )}
      <LeyendaColores />

      {error && <div className="alerta alerta-error" role="alert">{error}</div>}

      <div className="tabla-wrap">
        <table className="tabla">
          <thead>
            <tr>
              <th>Código</th><th>Cliente</th>{veTodas && <th>Sede</th>}<th>Otorgado</th><th>Capital</th>
              <th>Total</th><th>Saldo</th><th>Próx. vencimiento</th><th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {cargando && <tr><td colSpan={columnas} className="tabla-vacia">Cargando…</td></tr>}
            {!cargando && filas.length === 0 && otras.length === 0 && (
              <tr><td colSpan={columnas} className="tabla-vacia">
                {q ? 'No hay préstamos que coincidan con la búsqueda.'
                  : estado === 'mes' ? 'No hay préstamos que venzan este mes ni morosos.'
                  : estado !== 'todos' || sede ? 'No hay préstamos con ese filtro.' : 'Aún no hay préstamos registrados.'}
              </td></tr>
            )}
            {!cargando && filas.map((p) => {
              const color = colorVencimiento(p.primer_vencimiento_pendiente, p.estado_actual !== 'cancelado');
              return (
              <tr key={p.id} className={`fila-${color}`}>
                <td><Link className="enlace-cliente" to={`/prestamos/${p.id}`}><strong>{p.codigo}</strong></Link></td>
                <td><Link className="enlace-cliente" to={`/clientes/${p.cliente_id}`}>{p.cliente}</Link></td>
                {veTodas && <td>{nombreSede(sedes, p.sede)}</td>}
                <td>
                  {fecha(p.fecha_otorgamiento)}
                  <div className="suave chico">{p.plazo_meses} cuotas</div>
                </td>
                <td>{soles(p.monto_capital)}</td>
                <td>{soles(p.total_a_pagar)}</td>
                <td>
                  {soles(p.saldo_pendiente)}
                  {p.estado_actual === 'vencido' && (
                    <div className="txt-error chico">Vencido {soles(p.saldo_vencido)}</div>
                  )}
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
                </td>
              </tr>
              );
            })}
            {!cargando && otras.length > 0 && (
              <tr className="fila-separador">
                <td colSpan={columnas}>
                  <strong>De otras sedes</strong>{' '}
                  <span className="suave chico">· coinciden con la búsqueda, pero se atienden en su sede</span>
                </td>
              </tr>
            )}
            {!cargando && otras.map((p) => {
              const color = colorVencimiento(p.primer_vencimiento_pendiente, p.estado_actual !== 'cancelado');
              return (
                <tr key={p.id} className={`fila-${color} fila-otra-sede`}>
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
                  <td>
                    {soles(p.saldo_pendiente)}
                    {Number(p.mora_pendiente) > 0 && <div className="txt-error chico">Mora {soles(p.mora_pendiente)}</div>}
                  </td>
                  <td>{p.estado_actual === 'cancelado' ? '—' : fecha(p.primer_vencimiento_pendiente)}</td>
                  <td><span className={`badge badge-${p.estado_actual}`}>{estadoTexto(p.estado_actual)}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!cargando && filas.length === 100 && (
        <p className="suave chico">Se muestran los primeros 100. Afina la búsqueda para ver otros.</p>
      )}
    </div>
  );
}