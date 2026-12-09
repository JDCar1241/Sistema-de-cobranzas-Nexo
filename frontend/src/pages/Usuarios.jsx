import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { ETIQUETA_ROL } from '../config/rutas';
import { useSedes, nombreSede, VEN_TODAS } from '../lib/sedes';
import { CARGOS, grupoDe, DIRECCION, SIN_SEDE, iniciales, tonoAvatar } from '../lib/personal';
import SelectorSede from '../components/SelectorSede.jsx';
import Icono from '../components/Icono.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useConfirmar } from '../components/Confirmar.jsx';

const ROLES = CARGOS.map((c) => c.rol);
const MAX_AVATARES = 5;

// Portada del personal: una tarjeta por sede con su equipo y, debajo, la lista para editar.
export default function Usuarios() {
  const sedes = useSedes();
  const { perfil } = useAuth();
  const [params, setParams] = useSearchParams();
  const filtro = params.get('sede') || '';
  const [lista, setLista] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [verInactivos, setVerInactivos] = useState(false);
  const [form, setForm] = useState(null);   // { modo: 'editar' | 'clave', ...datos }
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');
  const refLista = useRef(null);
  const refForm = useRef(null);
  const [confirmar, dialogo] = useConfirmar();

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    try {
      const r = await api('/usuarios');
      setLista(Array.isArray(r) ? r : r.usuarios || r.data || []);
    } catch (e) {
      setError(e.message);
    }
    setCargando(false);
  }, []);

  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { if (form) refForm.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, [form]);

  // Grupos: cada sede, la dirección (ve todas) y, si hubiera, personal sin sede
  const grupos = useMemo(() => {
    const porGrupo = {};
    for (const u of lista) (porGrupo[grupoDe(u)] ||= []).push(u);
    const g = [{ clave: DIRECCION, nombre: 'Todas las sedes', icono: 'shield', total: true,
      sub: 'Administradores y gerentes', personas: porGrupo[DIRECCION] || [] }];
    for (const s of sedes) g.push({ clave: s.codigo, nombre: s.nombre, icono: 'pin', personas: porGrupo[s.codigo] || [] });
    if (porGrupo[SIN_SEDE]?.length) {
      g.push({ clave: SIN_SEDE, nombre: 'Sin sede', icono: 'alert', alerta: true, personas: porGrupo[SIN_SEDE] });
    }
    return g;
  }, [lista, sedes]);

  const nombreGrupo = (clave) => grupos.find((g) => g.clave === clave)?.nombre || nombreSede(sedes, clave);
  const activos = lista.filter((u) => u.activo);
  const sinSede = lista.filter((u) => grupoDe(u) === SIN_SEDE).length;

  const visibles = lista.filter((u) => {
    if (filtro && grupoDe(u) !== filtro) return false;
    if (!verInactivos && !u.activo) return false;
    const q = busqueda.trim().toLowerCase();
    return !q || u.nombre?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q) || u.dni?.includes(q);
  });

  function verGrupo(clave) {
    setParams(clave ? { sede: clave } : {}, { replace: true });
    setTimeout(() => refLista.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  }

  const abrir = (f) => { setForm(f); setErrorForm(''); setOk(''); };

  async function guardar(e) {
    e.preventDefault();
    setErrorForm('');
    if (form.modo === 'clave' && form.password.length < 8)
      return setErrorForm('La contraseña debe tener al menos 8 caracteres.');
    if (form.modo === 'editar') {
      if (!form.nombre.trim()) return setErrorForm('Falta el nombre.');
      if (form.dni && !/^\d{8}$/.test(form.dni)) return setErrorForm('El DNI debe tener 8 dígitos (o déjalo vacío).');
      if (!VEN_TODAS.includes(form.rol) && !form.sede)
        return setErrorForm('Elige la sede: asesores y cobranzas solo trabajan con su sede.');
    }
    if (!(await confirmarCambios())) return;

    setGuardando(true);
    try {
      if (form.modo === 'editar') {
        await api(`/usuarios/${form.id}`, {
          method: 'PATCH',
          body: {
            nombre: form.nombre.trim(), rol: form.rol, sede: form.sede || null, activo: form.activo,
            // el DNI solo se envía si cambió
            ...(form.dni !== form.dniOriginal ? { dni: form.dni || null } : {}),
          },
        });
        setOk(`Cambios guardados para ${form.nombre.trim()}.`);
      } else {
        await api(`/usuarios/${form.id}/password`, { method: 'POST', body: { password: form.password } });
        setOk(`Contraseña actualizada para ${form.titulo}.`);
      }
      setForm(null);
      cargar();
    } catch (err) {
      setErrorForm(err.message);
    }
    setGuardando(false);
  }

  // Pide confirmación antes de cambios que afectan el acceso de una persona
  async function confirmarCambios() {
    if (form.modo === 'clave') {
      return confirmar({
        titulo: `¿Cambiar la contraseña de ${form.titulo}?`,
        mensaje: 'Su contraseña actual dejará de funcionar. Entrégale la nueva por privado.',
        accion: 'Cambiar contraseña',
      });
    }
    const orig = lista.find((u) => u.id === form.id);
    if (!orig) return true;
    const nombre = form.nombre.trim();
    const cambios = [];
    if (orig.rol !== form.rol)
      cambios.push(['Cargo', `${ETIQUETA_ROL[orig.rol] || orig.rol} → ${ETIQUETA_ROL[form.rol] || form.rol}`]);
    if ((orig.sede || '') !== (form.sede || ''))
      cambios.push(['Sede', `${orig.sede ? nombreSede(sedes, orig.sede) : 'Todas'} → ${form.sede ? nombreSede(sedes, form.sede) : 'Todas'}`]);

    if (orig.activo && !form.activo) {
      return confirmar({
        titulo: `¿Desactivar a ${nombre}?`,
        mensaje: 'No podrá iniciar sesión desde ahora. Sus clientes, préstamos y pagos se conservan, y puedes reactivarlo después.',
        detalle: cambios,
        accion: 'Desactivar',
        peligro: true,
      });
    }
    if (!orig.activo && form.activo) {
      return confirmar({
        titulo: `¿Reactivar a ${nombre}?`,
        mensaje: 'Podrá volver a iniciar sesión con su contraseña.',
        detalle: cambios,
        accion: 'Reactivar',
      });
    }
    if (cambios.length) {
      return confirmar({
        titulo: `¿Cambiar el cargo o la sede de ${nombre}?`,
        mensaje: 'Cambiará lo que puede ver y hacer en el sistema desde su próximo ingreso.',
        detalle: cambios,
        accion: 'Guardar cambios',
        peligro: true,
      });
    }
    return true;
  }

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  return (
    <div className="pagina pagina-ancha">
      <div className="cabecera-pagina">
        <div>
          <h1>Personal por sede</h1>
          <p className="suave">Crea al personal de cada sede y asigna su cargo. Desactiva en vez de eliminar.</p>
        </div>
        <Link className="btn btn-auto" to="/usuarios/nuevo">
          <span className="btn-ic"><Icono n="userPlus" size={18} /> Crear usuario</span>
        </Link>
      </div>

      {dialogo}
      {ok && <div className="alerta alerta-ok">{ok}</div>}
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}

      <div className="stats">
        <div className="stat">
          <span className="stat-ic ic-verde"><Icono n="users" /></span>
          <div><span className="suave chico">Personal activo</span><strong>{cargando ? '…' : activos.length}</strong></div>
        </div>
        <div className="stat">
          <span className="stat-ic ic-azul"><Icono n="pin" /></span>
          <div><span className="suave chico">Sedes</span><strong>{sedes.length || '…'}</strong></div>
        </div>
        <div className="stat">
          <span className="stat-ic ic-gris"><Icono n="lock" /></span>
          <div><span className="suave chico">Inactivos</span><strong>{cargando ? '…' : lista.length - activos.length}</strong></div>
        </div>
        {sinSede > 0 && (
          <div className="stat">
            <span className="stat-ic ic-rojo"><Icono n="alert" /></span>
            <div><span className="suave chico">Sin sede asignada</span><strong className="txt-error">{sinSede}</strong></div>
          </div>
        )}
      </div>

      <section className="seccion">
        <h2>Sedes</h2>
        <div className="sedes-grid">
          {grupos.map((g) => {
            const act = g.personas.filter((u) => u.activo);
            const porRol = ROLES.map((r) => [r, act.filter((u) => u.rol === r).length]).filter(([, n]) => n);
            return (
              <article key={g.clave} className={`sede-card ${filtro === g.clave ? 'activa' : ''} ${g.alerta ? 'sede-alerta' : ''} ${g.total ? 'sede-total' : ''}`}>
                <header className="sede-cab">
                  <span className="atajo-ic"><Icono n={g.icono} size={20} /></span>
                  <div>
                    <h3>{g.nombre}</h3>
                    <span className="suave chico">
                      {g.sub ? `${g.sub} · ` : ''}{cargando ? '…' : `${act.length} ${act.length === 1 ? 'activo' : 'activos'}`}
                    </span>
                  </div>
                </header>

                {cargando ? (
                  <p className="suave chico sede-vacia">Cargando…</p>
                ) : act.length ? (
                  <div className="avatares" aria-label={`Equipo de ${g.nombre}`}>
                    {act.slice(0, MAX_AVATARES).map((u) => (
                      <span key={u.id} className={`avatar ${tonoAvatar(u.nombre)}`} title={`${u.nombre} · ${ETIQUETA_ROL[u.rol]}`}>
                        {iniciales(u.nombre)}
                      </span>
                    ))}
                    {act.length > MAX_AVATARES && <span className="avatar av-mas">+{act.length - MAX_AVATARES}</span>}
                  </div>
                ) : (
                  <p className="suave chico sede-vacia">
                    {g.total ? 'Aún no hay administradores ni gerentes con acceso a todas las sedes.' : 'Todavía no hay personal en esta sede.'}
                  </p>
                )}

                <div className="chips">
                  {porRol.map(([r, n]) => <span key={r} className="chip">{ETIQUETA_ROL[r]} · {n}</span>)}
                  {!cargando && !g.alerta && g.clave !== DIRECCION && !porRol.some(([r]) => r === 'cobranzas') && (
                    <span className="chip chip-aviso">Sin cobranzas</span>
                  )}
                </div>

                <div className="sede-acciones">
                  <button type="button" className="btn btn-sec btn-chico" onClick={() => verGrupo(g.clave)}>Ver personal</button>
                  {!g.alerta && (
                    <Link className="btn btn-chico" to={`/usuarios/nuevo?sede=${g.clave}`}>
                      {g.total ? '+ Crear administrador' : '+ Crear aquí'}
                    </Link>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {form && (
        <form ref={refForm} onSubmit={guardar} noValidate className="tarjeta" style={{ marginBottom: '1.25rem' }}>
          <h2>{form.modo === 'editar' ? `Editar a ${form.titulo}` : `Nueva contraseña para ${form.titulo}`}</h2>

          {form.modo === 'editar' && (
            <>
              <div className="grid-2">
                <div className="campo">
                  <label htmlFor="u_nombre">Nombre</label>
                  <input id="u_nombre" value={form.nombre} onChange={set('nombre')} />
                </div>
                <div className="campo">
                  <label htmlFor="u_dni">DNI</label>
                  <input id="u_dni" inputMode="numeric" maxLength={8} placeholder="8 dígitos" value={form.dni}
                    onChange={(e) => setForm({ ...form, dni: e.target.value.replace(/\D/g, '').slice(0, 8) })} />
                </div>
                <div className="campo">
                  <label htmlFor="u_rol">Cargo</label>
                  <select id="u_rol" value={form.rol} onChange={set('rol')}
                    disabled={form.id === perfil?.id && form.rol === 'administrador'}>
                    {ROLES.map((r) => <option key={r} value={r}>{ETIQUETA_ROL[r]}</option>)}
                  </select>
                </div>
                <div className="campo">
                  <label htmlFor="u_sede">Sede</label>
                  <SelectorSede id="u_sede" className="" valor={form.sede || ''}
                    todas={VEN_TODAS.includes(form.rol)}
                    onChange={(v) => setForm({ ...form, sede: v })} />
                </div>
              </div>
              {VEN_TODAS.includes(form.rol) && (
                <p className="ayuda" style={{ marginTop: '-.5rem', marginBottom: '1rem' }}>
                  Gerente y administrador ven todas las sedes; la sede es opcional.
                </p>
              )}
              <label className="check">
                <input type="checkbox" checked={form.activo} onChange={set('activo')}
                  disabled={form.id === perfil?.id && form.activo} /> Usuario activo
              </label>
              {form.id === perfil?.id && (
                <p className="ayuda">
                  Es tu propia cuenta: no puedes desactivarte ni quitarte el cargo de administrador.
                  Otro administrador tendría que hacerlo.
                </p>
              )}
            </>
          )}
          {form.modo === 'clave' && (
            <div className="campo">
              <label htmlFor="u_pass">Contraseña nueva (mínimo 8 caracteres)</label>
              <input id="u_pass" type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
            </div>
          )}

          {errorForm && <div className="alerta alerta-error" role="alert">{errorForm}</div>}
          <div className="acciones" style={{ marginTop: '.75rem' }}>
            <button className="btn btn-auto" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</button>
            <button type="button" className="btn btn-sec btn-auto" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
      )}

      <section className="seccion" ref={refLista}>
        <div className="seccion-cab">
          <h2>
            {!filtro ? 'Todo el personal'
              : filtro === DIRECCION ? 'Administradores y gerentes (todas las sedes)'
              : `Personal de ${nombreGrupo(filtro)}`}
          </h2>
          {filtro && <button type="button" className="btn-enlace" onClick={() => verGrupo('')}>Ver todo el personal</button>}
        </div>

        <div className="barra-filtros">
          <input className="buscador" type="search" placeholder="Buscar por nombre, DNI o correo"
            value={busqueda} onChange={(e) => setBusqueda(e.target.value)} aria-label="Buscar personal" />
          <select className="selector-sede" value={filtro} onChange={(e) => verGrupo(e.target.value)} aria-label="Sede">
            <option value="">Todo el personal</option>
            {grupos.map((g) => <option key={g.clave} value={g.clave}>{g.nombre}</option>)}
          </select>
          <label className="check filtro-check">
            <input type="checkbox" checked={verInactivos} onChange={(e) => setVerInactivos(e.target.checked)} /> Mostrar inactivos
          </label>
        </div>

        <div className="tabla-wrap">
          <table className="tabla">
            <thead><tr><th>Nombre</th><th>Correo</th><th>Cargo</th><th>Sede</th><th>Estado</th><th></th></tr></thead>
            <tbody>
              {cargando && <tr><td colSpan="6" className="tabla-vacia">Cargando…</td></tr>}
              {!cargando && visibles.length === 0 && (
                <tr><td colSpan="6" className="tabla-vacia">
                  {filtro && filtro !== SIN_SEDE
                    ? <>No hay personal aquí. <Link className="enlace-cliente" to={`/usuarios/nuevo?sede=${filtro}`}>Crear el primero</Link></>
                    : 'No hay usuarios que coincidan.'}
                </td></tr>
              )}
              {!cargando && visibles.map((u) => (
                <tr key={u.id}>
                  <td>
                    <span className="persona">
                      <span className={`avatar avatar-chico ${tonoAvatar(u.nombre)}`}>{iniciales(u.nombre)}</span>
                      <span className="persona-txt">
                        <strong>{u.nombre}</strong>
                        {u.dni && <span className="suave chico">DNI {u.dni}</span>}
                      </span>
                    </span>
                  </td>
                  <td>{u.email || '—'}</td>
                  <td>{ETIQUETA_ROL[u.rol] || u.rol}</td>
                  <td>
                    {u.sede ? nombreSede(sedes, u.sede)
                      : VEN_TODAS.includes(u.rol) ? <span className="suave">Todas</span>
                      : <span className="txt-error">Sin sede</span>}
                  </td>
                  <td>
                    <span className={`badge ${u.activo ? 'badge-vigente' : 'badge-cancelado'}`}>
                      {u.activo ? 'Activo' : 'Inactivo'}
                    </span>
                  </td>
                  <td className="celda-acciones">
                    <button className="btn-enlace"
                      onClick={() => abrir({ modo: 'editar', id: u.id, titulo: u.nombre, nombre: u.nombre, dni: u.dni || '', dniOriginal: u.dni || '', rol: u.rol, sede: u.sede || '', activo: !!u.activo })}>
                      Editar
                    </button>
                    <button className="btn-enlace"
                      onClick={() => abrir({ modo: 'clave', id: u.id, titulo: u.nombre, password: '' })}>
                      Cambiar contraseña
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
