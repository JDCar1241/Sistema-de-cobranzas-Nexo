import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useTiempoReal } from '../lib/useTiempoReal';
import { useAuth } from '../context/AuthContext.jsx';
import { RUTAS, ETIQUETA_ROL } from '../config/rutas';
import { soles, fecha, hoyLima, estadoTexto } from '../lib/fmt';
import Icono, { ICONO_RUTA } from '../components/Icono.jsx';
import PrestamosLista from './PrestamosLista.jsx';

function saludo() {
  const h = Number(
    new Date().toLocaleString('en-US', { timeZone: 'America/Lima', hour: 'numeric', hour12: false })
  ) % 24;
  if (h < 12) return 'Buenos días';
  if (h < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

function fechaLarga() {
  // con la fecha simulada de pruebas, si la hay (35_fecha_simulada.sql)
  const t = new Date(`${hoyLima()}T12:00:00-05:00`).toLocaleDateString('es-PE', {
    timeZone: 'America/Lima', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export default function Inicio() {
  const { perfil } = useAuth();
  const [stats, setStats] = useState(null);
  const [recientes, setRecientes] = useState([]);
  const [pendientes, setPendientes] = useState(0);
  const [fondos, setFondos] = useState(0);   // reposiciones por atender (gerente) o en camino (asesor)
  const resuelve = ['gerente', 'administrador'].includes(perfil?.rol);
  const [version, setVersion] = useState(0);
  useTiempoReal(['pagos', 'prestamos'], () => setVersion((v) => v + 1));

  // Solicitudes que esperan aprobación del gerente
  useEffect(() => {
    if (!resuelve) return;
    supabase.from('solicitudes_prestamo').select('id', { count: 'exact', head: true })
      .eq('estado', 'pendiente')
      .then(({ count }) => setPendientes(count || 0));
  }, [resuelve]);

  // Reposición de fondos (54): el gerente ve las pedidas; el asesor, el envío que debe registrar
  useEffect(() => {
    if (!perfil?.rol || !['gerente', 'administrador', 'asesor'].includes(perfil.rol)) return;
    supabase.from('solicitudes_fondos').select('id', { count: 'exact', head: true })
      .eq('estado', resuelve ? 'solicitada' : 'enviada')
      .then(({ count }) => setFondos(count || 0));
  }, [perfil?.rol, resuelve]);

  useEffect(() => {
    (async () => {
      // Lima es UTC-5 todo el año (sin horario de verano)
      const desdeHoy = `${hoyLima()}T00:00:00-05:00`;
      const contar = (tabla, filtro) => {
        const q = supabase.from(tabla).select('*', { count: 'exact', head: true });
        return filtro ? filtro(q) : q;
      };

      const [cHoy, pHoy, vig, ven, ultimos] = await Promise.all([
        contar('clientes', (q) => q.gte('created_at', desdeHoy)),
        contar('prestamos', (q) => q.gte('created_at', desdeHoy)),
        contar('v_prestamos', (q) => q.eq('estado_actual', 'vigente')),
        contar('v_prestamos', (q) => q.eq('estado_actual', 'vencido')),
        // pagados y extrajudiciales solo se ven al buscarlos
        supabase.from('v_prestamos')
          .select('id, codigo, cliente, monto_capital, fecha_otorgamiento, estado_actual')
          .in('estado_actual', ['vigente', 'vencido'])
          .order('created_at', { ascending: false }).limit(5),
      ]);

      setStats({
        clientesHoy: cHoy.count || 0,
        prestamosHoy: pHoy.count || 0,
        vigentes: vig.count || 0,
        vencidos: ven.count || 0,
      });
      setRecientes(ultimos.data || []);
    })();
  }, [version]);

  const rol = perfil?.rol;
  const accesos = RUTAS.filter((r) => r.roles.includes(rol));
  // Quien cobra ve en el Inicio la lista de préstamos por cobrar, con buscador y filtros
  const cobra = ['administrador', 'asesor'].includes(rol);
  // El asesor ya tiene Registrar cliente y préstamo arriba y lo demás en el menú:
  // no se le repiten las secciones
  const atajos = rol === 'asesor' ? [] : accesos;
  const nuevos = accesos.filter((r) => r.path.endsWith('/nuevo'));
  const secciones = accesos.filter((r) => !r.path.endsWith('/nuevo'));
  const destacados = nuevos.length ? nuevos : secciones.slice(0, 2);
  const primerNombre = perfil?.nombre?.split(' ')[0] || '';
  const v = (n) => (stats ? n : '…');

  const tarjetas = [
    ['Clientes nuevos hoy', v(stats?.clientesHoy), 'userPlus', 'ic-azul', ''],
    ['Préstamos de hoy', v(stats?.prestamosHoy), 'plusCircle', 'ic-verde', ''],
    ['Préstamos vigentes', v(stats?.vigentes), 'check', 'ic-ok', ''],
    ['Préstamos morosos', v(stats?.vencidos), 'alert',
      stats?.vencidos ? 'ic-rojo' : 'ic-gris', stats?.vencidos ? 'txt-error' : ''],
  ];

  return (
    <div className="pagina inicio">
      <header className="hero">
        <div>
          <span className="hero-rol">{ETIQUETA_ROL[rol] || '\u00a0'}</span>
          <h1>{saludo()}{primerNombre && `, ${primerNombre}`}</h1>
          <p>{fechaLarga()}</p>
        </div>
        <div className="hero-acciones">
          {destacados.map((r, i) => (
            <Link key={r.path} to={`/${r.path}`} className={i === 0 ? 'hero-btn hero-btn-1' : 'hero-btn'}>
              <Icono n={ICONO_RUTA[r.path]} size={20} />
              {r.titulo}
            </Link>
          ))}
        </div>
      </header>

      {pendientes > 0 && (
        <div className="alerta alerta-aviso">
          Hay <strong>{pendientes}</strong> {pendientes === 1 ? 'solicitud' : 'solicitudes'} de préstamo
          esperando tu aprobación. <Link className="enlace-cliente" to="/solicitudes"><strong>Revisar</strong></Link>
        </div>
      )}

      {fondos > 0 && (
        <div className="alerta alerta-aviso">
          {resuelve
            ? <>Hay <strong>{fondos}</strong> {fondos === 1 ? 'pedido' : 'pedidos'} de reposición de fondos esperando tu aprobación.{' '}</>
            : <>El gerente te envió fondos: cuando lleguen, registra la recepción para que entren a la caja.{' '}</>}
          <Link className="enlace-cliente" to="/solicitudes?tab=fondos"><strong>{resuelve ? 'Revisar' : 'Registrar'}</strong></Link>
        </div>
      )}

      <div className="stats">
        {tarjetas.map(([titulo, valor, icono, clase, txt]) => (
          <div key={titulo} className="stat">
            <span className={`stat-ic ${clase}`}><Icono n={icono} /></span>
            <div>
              <span className="suave chico">{titulo}</span>
              <strong className={txt}>{valor}</strong>
            </div>
          </div>
        ))}
      </div>

      {atajos.length > 0 && (
      <section className="seccion">
        <h2>Tus secciones</h2>
        <div className="atajos">
          {atajos.map((r) => (
            <Link key={r.path} to={`/${r.path}`} className="atajo">
              <span className="atajo-ic"><Icono n={ICONO_RUTA[r.path]} /></span>
              <span className="atajo-txt">
                <strong>{r.titulo}</strong>
                <span className="suave chico">{r.descripcion}</span>
              </span>
              <span className="atajo-flecha"><Icono n="arrow" size={18} /></span>
            </Link>
          ))}
        </div>
      </section>
      )}

      {cobra ? <PrestamosLista enInicio /> : (
      <section className="seccion">
        <div className="seccion-cab">
          <h2>Últimos préstamos registrados</h2>
          <Link className="enlace-cliente" to="/prestamos">Ver todos →</Link>
        </div>
        <div className="tabla-wrap">
          <table className="tabla">
            <thead>
              <tr><th>Código</th><th>Cliente</th><th>Otorgado</th><th>Capital</th><th>Estado</th></tr>
            </thead>
            <tbody>
              {recientes.length === 0 && (
                <tr><td colSpan="5" className="tabla-vacia">Aún no hay préstamos registrados.</td></tr>
              )}
              {recientes.map((p) => (
                <tr key={p.id}>
                  <td><Link className="enlace-cliente" to={`/prestamos/${p.id}`}><strong>{p.codigo}</strong></Link></td>
                  <td>{p.cliente}</td>
                  <td>{fecha(p.fecha_otorgamiento)}</td>
                  <td>{soles(p.monto_capital)}</td>
                  <td><span className={`badge badge-${p.estado_actual}`}>{estadoTexto(p.estado_actual)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      )}
    </div>
  );
}