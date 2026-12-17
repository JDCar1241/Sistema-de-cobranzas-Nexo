import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, consultarDni, leerDni } from '../lib/api';
import { ETIQUETA_ROL } from '../config/rutas';
import { useSedes, nombreSede, VEN_TODAS } from '../lib/sedes';
import { CARGOS, grupoDe, DIRECCION, generarClave } from '../lib/personal';
import Icono from '../components/Icono.jsx';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TODAS = '';   // valor de "sede" para gerente/administrador sin sede

// "MARÍA DEL PILAR QUISPE" -> "María del Pilar Quispe" (el proveedor devuelve todo en mayúsculas)
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
const nombrePropio = (t) => t.toLocaleLowerCase('es')
  .replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toLocaleUpperCase('es'))
  .split(' ')
  .map((w, i) => (i > 0 && PARTICULAS.has(w.toLocaleLowerCase('es')) ? w.toLocaleLowerCase('es') : w))
  .join(' ');

// Alta de personal: primero la sede, luego el cargo y al final los datos de acceso.
export default function UsuarioNuevo() {
  const sedes = useSedes();
  const [params] = useSearchParams();
  // null = aún sin elegir; '' = todas las sedes (llega como "direccion" desde la portada)
  const [sede, setSede] = useState(() => {
    const p = params.get('sede');
    return p === DIRECCION ? TODAS : p;
  });
  const [rol, setRol] = useState(() => (params.get('sede') === DIRECCION ? 'administrador' : ''));
  const [datos, setDatos] = useState({ nombre: '', email: '', password: '' });
  const [dni, setDni] = useState('');
  const [buscandoDni, setBuscandoDni] = useState(false);
  const [avisoDni, setAvisoDni] = useState('');
  const [verClave, setVerClave] = useState(false);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [creado, setCreado] = useState(null);
  const [copiado, setCopiado] = useState(false);
  const [conteo, setConteo] = useState({});   // personas activas por sede

  useEffect(() => {
    api('/usuarios')
      .then((r) => {
        const c = {};
        for (const u of Array.isArray(r) ? r : []) if (u.activo) c[grupoDe(u)] = (c[grupoDe(u)] || 0) + 1;
        setConteo(c);
      })
      .catch(() => {});   // el conteo es solo informativo
  }, []);

  const sedeTodas = sede === TODAS;
  const cargoPermitido = (r) => !sedeTodas || VEN_TODAS.includes(r);
  const elegirSede = (s) => {
    setSede(s);
    if (s === TODAS && !VEN_TODAS.includes(rol)) setRol('administrador');
    setError('');
  };

  const pasos = useMemo(() => [
    { n: 1, t: 'Sede', listo: sede !== null },
    { n: 2, t: 'Cargo', listo: !!rol },
    { n: 3, t: 'Acceso', listo: !!(datos.nombre.trim() && EMAIL.test(datos.email) && datos.password.length >= 8) },
  ], [sede, rol, datos]);
  const actual = pasos.find((p) => !p.listo)?.n ?? 4;

  const set = (k) => (e) => setDatos({ ...datos, [k]: e.target.value });

  // Consulta el DNI y completa el nombre (sigue siendo editable)
  async function buscarDni(num = dni) {
    if (!/^\d{8}$/.test(num)) return setAvisoDni('El DNI debe tener 8 dígitos.');
    setAvisoDni('');
    setBuscandoDni(true);
    try {
      const r = leerDni(await consultarDni(num));
      setDatos((d) => ({ ...d, nombre: nombrePropio(`${r.nombres} ${r.apellidos}`.trim()) }));
    } catch (e) {
      setAvisoDni(e.message === 'Sin resultados' ? 'No se encontraron datos para ese DNI. Escribe el nombre a mano.' : e.message);
    }
    setBuscandoDni(false);
  }

  function cambiarDni(e) {
    const num = e.target.value.replace(/\D/g, '').slice(0, 8);
    setDni(num);
    setAvisoDni('');
    if (num.length === 8 && num !== dni) buscarDni(num);
  }
  const nombreLugar = (s) => (s === TODAS ? 'Todas las sedes' : nombreSede(sedes, s));

  async function crear(e) {
    e.preventDefault();
    setError('');
    if (sede === null) return setError('Elige la sede donde trabajará.');
    if (!rol) return setError('Elige el cargo.');
    if (dni && dni.length !== 8) return setError('El DNI debe tener 8 dígitos (o déjalo vacío).');
    if (!datos.nombre.trim()) return setError('Falta el nombre.');
    if (!EMAIL.test(datos.email.trim())) return setError('El correo no es válido.');
    if (datos.password.length < 8) return setError('La contraseña debe tener al menos 8 caracteres.');

    setGuardando(true);
    try {
      const u = await api('/usuarios', {
        method: 'POST',
        body: { email: datos.email.trim(), password: datos.password, nombre: datos.nombre.trim(), rol, sede: sede || null, dni: dni || null },
      });
      setCreado({ ...u, password: datos.password, dniPedido: dni || null });
      setConteo((c) => ({ ...c, [sede || DIRECCION]: (c[sede || DIRECCION] || 0) + 1 }));
    } catch (err) {
      setError(err.message);
    }
    setGuardando(false);
  }

  function otro() {
    setCreado(null);
    setCopiado(false);
    setRol('');
    setDatos({ nombre: '', email: '', password: '' });
    setDni('');
    setAvisoDni('');
    setVerClave(false);
  }

  async function copiar() {
    const texto = `Préstamos Castillo · ${window.location.origin}/login\nCorreo: ${creado.email}\nContraseña: ${creado.password}`;
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
    } catch {
      setCopiado(false);
    }
  }

  if (creado) {
    const lugar = nombreLugar(creado.sede ?? TODAS);
    return (
      <div className="pagina">
        <div className="exito">
          <div className="exito-icono">✓</div>
          <h1>Usuario creado</h1>
          <p className="suave">
            {creado.nombre}{creado.dni ? ` · DNI ${creado.dni}` : ''} ya puede iniciar sesión.
          </p>
          {creado.dniPedido && !creado.dni && (
            <div className="alerta alerta-aviso">
              El usuario se creó, pero el DNI no se guardó: falta ejecutar <code>supabase/05_dni_personal.sql</code>.
              Luego puedes agregarlo desde Usuarios → Editar.
            </div>
          )}
          <span className="exito-codigo">{creado.email}</span>
          <dl className="exito-datos">
            <div><dt>Sede</dt><dd>{lugar}</dd></div>
            <div><dt>Cargo</dt><dd>{ETIQUETA_ROL[creado.rol]}</dd></div>
            <div className="destacado"><dt>Contraseña inicial</dt><dd>{creado.password}</dd></div>
          </dl>
          <p className="ayuda" style={{ marginBottom: '1.25rem' }}>
            Entrégale estos datos en persona. Si la olvida, puedes cambiarla desde Usuarios.
          </p>
          <div className="exito-acciones">
            <button type="button" className="btn btn-auto" onClick={copiar}>{copiado ? 'Copiado ✓' : 'Copiar acceso'}</button>
            <button type="button" className="btn btn-sec btn-auto" onClick={otro}>Crear otro en {lugar}</button>
            <Link className="btn btn-sec btn-auto"
              to={creado.sede ? `/usuarios?sede=${creado.sede}` : `/usuarios?sede=${DIRECCION}`}>
              Ver personal
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pagina">
      <p className="migas"><Link to="/usuarios">← Usuarios</Link></p>
      <div className="cabecera-pagina">
        <div>
          <h1>Crear usuario</h1>
          <p className="suave">Cada persona del personal pertenece a una sede y solo ve los clientes de esa sede.</p>
        </div>
      </div>

      <ol className="pasos" aria-label="Avance">
        {pasos.map((p) => (
          <li key={p.n} className={`paso ${p.listo ? 'paso-listo' : ''} ${actual === p.n ? 'paso-actual' : ''}`}>
            <span className="paso-num">{p.listo ? '✓' : p.n}</span>
            <span>{p.t}</span>
          </li>
        ))}
      </ol>

      <form onSubmit={crear} noValidate>
        <section className="tarjeta seccion">
          <h2><span className="num-seccion">1</span> ¿En qué sede trabajará?</h2>
          <div className="opciones" role="radiogroup" aria-label="Sede">
            <button type="button" role="radio" aria-checked={sedeTodas}
              className={`opcion opcion-direccion ${sedeTodas ? 'activa' : ''}`} onClick={() => elegirSede(TODAS)}>
              <span className="opcion-ic"><Icono n="shield" size={20} /></span>
              <span className="opcion-txt">
                <strong>Todas las sedes</strong>
                <span className="suave chico">Acceso total: administrador o gerente</span>
              </span>
            </button>
            {sedes.map((s) => (
              <button key={s.codigo} type="button" role="radio" aria-checked={sede === s.codigo}
                className={`opcion ${sede === s.codigo ? 'activa' : ''}`} onClick={() => elegirSede(s.codigo)}>
                <span className="opcion-ic"><Icono n="pin" size={20} /></span>
                <span className="opcion-txt">
                  <strong>{s.nombre}</strong>
                  <span className="suave chico">{conteo[s.codigo] ? `${conteo[s.codigo]} en el equipo` : 'Sin personal aún'}</span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className={`tarjeta seccion ${sede === null ? 'atenuada' : ''}`}>
          <h2><span className="num-seccion">2</span> Cargo</h2>
          {sede === null && <p className="ayuda" style={{ marginTop: '-.4rem', marginBottom: '.9rem' }}>Primero elige la sede.</p>}
          <div className="opciones opciones-cargo" role="radiogroup" aria-label="Cargo">
            {CARGOS.map((c) => {
              const permitido = cargoPermitido(c.rol);
              return (
                <button key={c.rol} type="button" role="radio" aria-checked={rol === c.rol}
                  disabled={sede === null || !permitido}
                  className={`opcion ${rol === c.rol ? 'activa' : ''}`} onClick={() => { setRol(c.rol); setError(''); }}>
                  <span className="opcion-ic"><Icono n={c.icono} size={20} /></span>
                  <span className="opcion-txt">
                    <strong>{ETIQUETA_ROL[c.rol]}</strong>
                    <span className="suave chico">{permitido ? c.texto : 'Necesita una sede: elige una arriba.'}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className={`tarjeta seccion ${!rol ? 'atenuada' : ''}`}>
          <h2><span className="num-seccion">3</span> Datos de acceso</h2>
          <fieldset disabled={!rol} className="sin-marco">
            <div className="grid-2">
              <div className="campo">
                <label htmlFor="n_dni">DNI</label>
                <div className="campo-doc">
                  <input id="n_dni" inputMode="numeric" autoComplete="off" maxLength={8} placeholder="8 dígitos"
                    value={dni} onChange={cambiarDni}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); buscarDni(); } }} />
                  <button type="button" className="btn btn-sec btn-auto"
                    disabled={buscandoDni || dni.length < 8} onClick={() => buscarDni()}>
                    {buscandoDni ? 'Buscando…' : 'Buscar'}
                  </button>
                </div>
                {avisoDni
                  ? <p className="ayuda ayuda-aviso">{avisoDni}</p>
                  : <p className="ayuda">Opcional. Se guarda con el usuario y completa el nombre con los datos de RENIEC.</p>}
              </div>
              <div className="campo">
                <label htmlFor="n_nombre">Nombre completo</label>
                <input id="n_nombre" value={datos.nombre} onChange={set('nombre')} autoComplete="off" />
              </div>
            </div>
            <div className="campo">
              <label htmlFor="n_email">Correo</label>
              <input id="n_email" type="email" value={datos.email} onChange={set('email')}
                autoComplete="off" placeholder="nombre@empresa.com" />
            </div>
            <div className="campo">
              <label htmlFor="n_pass">Contraseña inicial (mínimo 8 caracteres)</label>
              <div className="campo-doc">
                <input id="n_pass" type={verClave ? 'text' : 'password'} value={datos.password}
                  onChange={set('password')} autoComplete="new-password" />
                <button type="button" className="btn btn-sec btn-auto btn-chico"
                  onClick={() => setVerClave((v) => !v)}>{verClave ? 'Ocultar' : 'Mostrar'}</button>
                <button type="button" className="btn btn-sec btn-auto btn-chico"
                  onClick={() => { setDatos({ ...datos, password: generarClave() }); setVerClave(true); }}>
                  <Icono n="key" size={16} /> Generar
                </button>
              </div>
            </div>
          </fieldset>

          {sede !== null && rol && (
            <div className="cliente-elegido">
              <span>
                <strong>{datos.nombre.trim() || 'Nuevo usuario'}</strong>
                <span className="suave"> · {ETIQUETA_ROL[rol]} en {nombreLugar(sede)}</span>
              </span>
            </div>
          )}

          {error && <div className="alerta alerta-error" role="alert">{error}</div>}
          <div className="acciones">
            <button className="btn btn-auto" disabled={guardando}>{guardando ? 'Creando…' : 'Crear usuario'}</button>
            <Link className="btn btn-sec btn-auto" to="/usuarios">Cancelar</Link>
          </div>
        </section>
      </form>
    </div>
  );
}
