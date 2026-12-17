import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useTiempoReal } from '../lib/useTiempoReal';
import { useAuth } from '../context/AuthContext.jsx';
import { RUTAS, ETIQUETA_ROL } from '../config/rutas';
import { soles, fecha, hoyLima, estadoTexto } from '../lib/fmt';
import Icono, { ICONO_RUTA } from '../components/Icono.jsx';
import PrestamosLista from './PrestamosLista.jsx';
import { useConfirmar } from '../components/Confirmar.jsx';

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
  // Resumen de solicitudes: préstamos por aprobar y caja / reposición de fondos (54)
  const [sol, setSol] = useState(null);
  const resuelve = ['gerente', 'administrador'].includes(perfil?.rol);
  const [version, setVersion] = useState(0);
  useTiempoReal(['pagos', 'prestamos'], () => setVersion((v) => v + 1));

  useEffect(() => {
    if (!perfil?.rol) return;
    (async () => {
      const [pend, caja, fondos] = await Promise.all([
        // el asesor solo ve las suyas; gerente y administrador, todas
        supabase.from('solicitudes_prestamo').select('id', { count: 'exact', head: true }).eq('estado', 'pendiente'),
        supabase.from('v_caja').select('nombre, saldo, abierta_at'),
        supabase.from('v_solicitudes_fondos').select('codigo, estado, monto_pedido, monto_enviado, sede_nombre')
          .in('estado', ['solicitada', 'enviada']).order('created_at', { ascending: false }),
      ]);
      setSol({
        prestamos: pend.count || 0,
        caja: caja.error ? null : (caja.data || []).reduce((t, c) => t + Number(c.saldo), 0),
        cajas: caja.data?.length || 0,
        // caja de la sede del asesor cerrada (55)
        cerrada: !caja.error && caja.data?.length === 1 && !caja.data[0].abierta_at,
        // el asesor abre y cierra la caja de su sede desde aquí
        miCaja: !caja.error && caja.data?.length === 1 ? caja.data[0] : null,
        fondos: fondos.data || [],
      });
    })();
  }, [perfil?.rol, version]);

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

      {sol && <ResumenSolicitudes sol={sol} resuelve={resuelve} onCambio={() => setVersion((v) => v + 1)} />}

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
// Tarjetas de Solicitudes en el Inicio: lo pendiente con el gerente y el efectivo en caja
function ResumenSolicitudes({ sol, resuelve, onCambio }) {
  const enCurso = sol.fondos[0];
  const porAprobar = sol.fondos.filter((f) => f.estado === 'solicitada').length;
  const enCamino = sol.fondos.find((f) => f.estado === 'enviada');

  const tarjetas = [
    {
      titulo: resuelve ? 'Préstamos por aprobar' : 'Préstamos enviados al gerente',
      valor: sol.prestamos,
      detalle: sol.prestamos
        ? (resuelve ? 'Superan el límite: revísalos' : 'Esperando aprobación')
        : (resuelve ? 'Nada pendiente' : 'Ninguno pendiente'),
      icono: 'inbox', clase: sol.prestamos ? (resuelve ? 'ic-rojo' : 'ic-azul') : 'ic-gris',
      to: '/solicitudes',
    },
    sol.caja != null && {
      titulo: resuelve && sol.cajas > 1 ? `Efectivo en caja (${sol.cajas} sedes)` : 'Efectivo en caja',
      valor: soles(sol.caja),
      detalle: resuelve ? 'Suma de las cajas de las sedes'
        : sol.cerrada ? 'Caja cerrada: se abre sola al prestar o cobrar en efectivo' : 'Caja abierta: lo que hay para entregar préstamos',
      icono: 'card', clase: !resuelve && sol.cerrada ? 'ic-gris' : 'ic-verde', caja: true,
      to: '/solicitudes?tab=fondos',
    },
    sol.caja != null && (resuelve
      ? {
          titulo: 'Reposiciones por aprobar',
          valor: porAprobar,
          detalle: porAprobar ? 'Pedidos de fondos de los asesores' : 'Nada pendiente',
          icono: 'trend', clase: porAprobar ? 'ic-rojo' : 'ic-gris',
          to: '/solicitudes?tab=fondos',
        }
      : {
          titulo: 'Reposición de fondos',
          valor: enCamino ? 'En camino' : enCurso ? 'Pedida' : 'Sin pedidos',
          detalle: enCamino
            ? `${enCamino.codigo}: ${soles(enCamino.monto_enviado)} enviados. Registra la recepción`
            : enCurso ? `${enCurso.codigo}: ${soles(enCurso.monto_pedido)} esperando al gerente` : 'Pídela cuando la caja baje',
          icono: 'trend', clase: enCamino ? 'ic-rojo' : enCurso ? 'ic-azul' : 'ic-gris',
          to: '/solicitudes?tab=fondos',
        }),
  ].filter(Boolean);

  return (
    <section className="seccion">
      <div className="seccion-cab">
        <h2>Solicitudes</h2>
        <Link className="enlace-cliente" to="/solicitudes">Ver solicitudes →</Link>
      </div>
      <div className="stats stats-solicitudes">
        {tarjetas.map((t) => (t.caja && !resuelve && sol.miCaja ? (
          <div key={t.titulo} className="stat">
            <span className={`stat-ic ${t.clase}`}><Icono n={t.icono} /></span>
            <div>
              <span className="suave chico">{t.titulo}</span>
              <strong>{t.valor}</strong>
              <span className="suave chico">{t.detalle}</span>
              <BotonCaja caja={sol.miCaja} onCambio={onCambio} />
            </div>
          </div>
        ) : (
          <Link key={t.titulo} to={t.to} className="stat stat-link">
            <span className={`stat-ic ${t.clase}`}><Icono n={t.icono} /></span>
            <div>
              <span className="suave chico">{t.titulo}</span>
              <strong>{t.valor}</strong>
              <span className="suave chico">{t.detalle}</span>
            </div>
          </Link>
        )))}
      </div>
    </section>
  );
}

// Abrir caja (aquí mismo, con confirmación) o cerrar caja (lleva al formulario
// de cierre en Solicitudes → Caja, porque hay que contar el efectivo) (55)
function BotonCaja({ caja, onCambio }) {
  const navigate = useNavigate();
  const [confirmar, dialogo] = useConfirmar();
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');

  async function abrir() {
    setError('');
    const seguro = await confirmar({
      titulo: `¿Abrir la caja de ${caja.nombre}?`,
      mensaje: 'Cuenta el efectivo: la caja abre con lo que quedó en el último cierre.',
      detalle: [['Efectivo en caja', soles(caja.saldo)]],
      accion: 'Abrir caja',
    });
    if (!seguro) return;
    setGuardando(true);
    const { error: e } = await supabase.rpc('abrir_caja');
    setGuardando(false);
    if (e) return setError(e.message);
    onCambio();
  }

  return (
    <>
      {dialogo}
      {error && <span className="txt-error chico" role="alert">{error}</span>}
      <div className="acciones acciones-caja">
        {caja.abierta_at
          ? <button className="btn btn-sec btn-auto btn-chico"
              onClick={() => navigate('/solicitudes?tab=fondos', { state: { cerrarCaja: true } })}>Cerrar caja</button>
          : <button className="btn btn-auto btn-chico" disabled={guardando} onClick={abrir}>
              {guardando ? 'Abriendo…' : 'Abrir caja'}</button>}
      </div>
    </>
  );
}
