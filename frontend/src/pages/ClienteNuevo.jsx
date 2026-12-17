import { useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { consultarDni, consultarRuc, leerDni, verificarRuc10 } from '../lib/api';
import { useAuth } from '../context/AuthContext.jsx';
import { useVeTodas, useSedes, nombreSede } from '../lib/sedes';
import SelectorSede from '../components/SelectorSede.jsx';
import { telefonoValido } from '../lib/fmt';
import { rucDeDni, problemaRuc } from '../lib/ruc';

const VACIO = {
  tipo: 'natural',
  dni: '', nombres: '', apellidos: '', tiene_ruc: false,
  ruc: '', razon_social: '',
  rep_dni: '', rep_nombres: '', rep_apellidos: '',
  telefono: '', correo: '', direccion: '',
  declara: false,   // declaración jurada de que los datos son verdaderos
};

// Quien firma la declaración: la persona, o el representante si es empresa
function nombreDeclarante(f, esEmpresa) {
  const n = esEmpresa ? `${f.rep_nombres} ${f.rep_apellidos}` : `${f.nombres} ${f.apellidos}`;
  return n.trim();
}

const soloDigitos = (v, max) => v.replace(/\D/g, '').slice(0, max);

// Aceptan varios formatos posibles de respuesta del proveedor
function leerRuc(resp) {
  const d = resp?.data ?? resp ?? {};
  const razon = d.razon_social ?? d.nombre_o_razon_social ?? d.razonSocial ?? d.nombre ?? '';
  if (!razon) throw new Error('Sin resultados');
  return {
    razon_social: razon,
    direccion: d.direccion ?? d.domicilio_fiscal ?? '',
    estado: String(d.estado ?? '').toUpperCase(),         // ACTIVO, BAJA DE OFICIO, BAJA DEFINITIVA…
    condicion: String(d.condicion ?? '').toUpperCase(),   // HABIDO, NO HABIDO…
    representantes: Array.isArray(d.representantes) ? d.representantes : null,
  };
}

// Solo sirven representantes con DNI (la tabla representantes exige DNI de 8 dígitos)
const conDni = (r) => r.tipoDocumento === 'DNI' && /^\d{8}$/.test(r.documento);

// El que firma: primero el gerente general, luego otro gerente o titular, luego el primero
function preferido(lista) {
  const orden = [/GERENTE\s+GENERAL/, /GERENTE/, /TITULAR|REPRESENTANTE|PRESIDENTE/];
  for (const re of orden) {
    const r = lista.find((x) => re.test(x.cargo));
    if (r) return r;
  }
  return lista[0];
}

// SUNAT da el nombre como "APELLIDO_P APELLIDO_M NOMBRES": se usa solo si falla la consulta del DNI
function partirNombre(nombre) {
  const p = nombre.split(/\s+/).filter(Boolean);
  if (p.length < 3) return { apellidos: p[0] || '', nombres: p.slice(1).join(' ') };
  return { apellidos: p.slice(0, 2).join(' '), nombres: p.slice(2).join(' ') };
}

// IMPORTANTE: vive FUERA de ClienteNuevo. Si se define dentro, React la recrea
// en cada tecla y el campo pierde el foco.
function Busqueda({ clave, valor, max, etiqueta, placeholder, onChange, onBuscar, buscando, aviso }) {
  return (
    <div className="campo">
      <label htmlFor={clave}>{etiqueta}</label>
      <div className="campo-doc">
        <input
          id={clave}
          inputMode="numeric"
          autoComplete="off"
          maxLength={max}
          value={valor}
          placeholder={placeholder}
          onChange={onChange}
        />
        <button
          type="button"
          className="btn btn-sec btn-auto"
          disabled={buscando === clave || valor.length < max}
          onClick={() => onBuscar(clave)}
        >
          {buscando === clave ? 'Buscando…' : 'Buscar'}
        </button>
      </div>
      {valor.length > 0 && valor.length < max && !aviso[clave] && (
        <p className="ayuda">Faltan {max - valor.length} dígito{max - valor.length === 1 ? '' : 's'}: {etiqueta.startsWith('RUC') ? 'el RUC' : 'el DNI'} tiene {max}. Se busca solo al completarlo.</p>
      )}
      {aviso[clave] && <p className="ayuda ayuda-aviso">{aviso[clave]}</p>}
    </div>
  );
}

// El DNI o RUC ya está registrado: en esta sede se abre su ficha; en otra, se avisa dónde
function AvisoYaCliente({ existe, sedes }) {
  return (
    <div className="alerta alerta-error" role="alert">
      <strong>{existe.nombre} ya es cliente</strong>
      {existe.sede ? (
        <> de la sede {nombreSede(sedes, existe.sede)}. No se registra de nuevo, pero desde aquí puedes{' '}
          <Link to="/prestamos/nuevo" state={{ clienteId: existe.id }}>otorgarle un préstamo</Link>.</>
      ) : (
        <>. No se registra de nuevo: <Link to={`/clientes/${existe.id}`}>ver su ficha</Link> o{' '}
          <Link to="/prestamos/nuevo" state={{ clienteId: existe.id }}>otorgarle un préstamo</Link>.</>
      )}
    </div>
  );
}

export default function ClienteNuevo() {
  const { perfil } = useAuth();
  // El administrador elige la sede del cliente; el resto registra en la suya
  const eligeSede = useVeTodas();
  const [sede, setSede] = useState(perfil?.sede || '');
  const [f, setF] = useState(VACIO);
  const [buscando, setBuscando] = useState('');
  const [aviso, setAviso] = useState({});
  const [reps, setReps] = useState([]);   // representantes legales según SUNAT
  // Solo se escribe el representante a mano si SUNAT no pudo darlo; si lo dio,
  // únicamente se elige entre los suyos.
  const [repManual, setRepManual] = useState(false);
  const [error, setError] = useState('');
  // DNI o RUC que ya es cliente (de esta u otra sede): no se registra de nuevo
  const [existe, setExiste] = useState(null);
  const sedes = useSedes();
  const [guardando, setGuardando] = useState(false);
  const [creado, setCreado] = useState(null);
  // El nombre de una persona sale completo de RENIEC con su DNI; a mano solo si la consulta falló
  const [dniReniec, setDniReniec] = useState('');   // DNI cuyo nombre vino de RENIEC
  const [dniManual, setDniManual] = useState('');   // DNI que RENIEC no pudo dar: se escribe a mano
  const nombreDeReniec = f.dni.length === 8 && dniReniec === f.dni;
  const nombreAMano = f.dni.length === 8 && dniManual === f.dni;
  // RUC 10: se marca solo si SUNAT confirma que la persona lo tiene y está activo
  const [rucSunat, setRucSunat] = useState({ estado: '', datos: null, msg: '' });   // '' | buscando | ok | error
  // Empresa: estado y condición del RUC 20 en SUNAT. Solo se registra si está ACTIVO
  const [empresaSunat, setEmpresaSunat] = useState({ ruc: '', estado: '', condicion: '' });

  async function marcarRuc(marcado) {
    if (!marcado) {
      setF((p) => ({ ...p, tiene_ruc: false }));
      return setRucSunat({ estado: '', datos: null, msg: '' });
    }
    const ruc = rucDeDni(f.dni);
    if (!ruc) return setRucSunat({ estado: 'error', datos: null, msg: 'Primero escribe el DNI.' });
    setF((p) => ({ ...p, tiene_ruc: true }));
    setRucSunat({ estado: 'buscando', datos: null, msg: '' });
    try {
      const d = await verificarRuc10(ruc);
      if (!d.activo) {
        setF((p) => ({ ...p, tiene_ruc: false }));
        return setRucSunat({ estado: 'error', datos: d,
          msg: `El RUC ${ruc} está ${d.estado || 'sin estado'} en SUNAT: no puede recibir facturas. Solo boleta.` });
      }
      setRucSunat({ estado: 'ok', datos: d, msg: '' });
    } catch (e) {
      setF((p) => ({ ...p, tiene_ruc: false }));
      setRucSunat({ estado: 'error', datos: null, msg: `${e.message}.`.replace(/\.\.$/, '.') });
    }
  }

  // Otro DNI: se borra el nombre anterior y, con 8 dígitos, se busca solo en RENIEC
  function cambiarDni(e) {
    const dni = soloDigitos(e.target.value, 8);
    if (dni === f.dni) return;
    setF((p) => ({ ...p, dni, nombres: '', apellidos: '', tiene_ruc: false, declara: false }));
    setRucSunat({ estado: '', datos: null, msg: '' });
    setAviso((a) => ({ ...a, dni: '' }));
    setExiste(null);
    if (dni.length === 8) comprobarYBuscar('dni', dni);
  }

  // ¿Ya es cliente? Se revisa en todas las sedes antes de consultar RENIEC o SUNAT
  async function yaRegistrado(campo, valor) {
    const [{ data: propio }, { data: otras }] = await Promise.all([
      supabase.from('clientes').select('id, nombre_mostrar').eq(campo, valor).maybeSingle(),
      supabase.rpc('buscar_clientes_otras_sedes', { p_texto: valor }),
    ]);
    if (propio) return { doc: valor, id: propio.id, nombre: propio.nombre_mostrar };
    const otra = (otras || []).find((c) => c[campo] === valor);
    return otra ? { doc: valor, id: otra.id, nombre: otra.nombre_mostrar, sede: otra.sede } : null;
  }

  async function comprobarYBuscar(clave, valor) {
    if (clave === 'dni' || clave === 'ruc') {
      const num = valor ?? f[clave];
      const ya = await yaRegistrado(clave, num);
      if (ya) { setExiste(ya); return; }
    }
    buscar(clave, valor);
  }

  const set = (k, max) => (e) => {
    const v = max ? soloDigitos(e.target.value, max) : e.target.value;
    setF((p) => ({ ...p, [k]: v }));
  };

  const esEmpresa = f.tipo === 'juridica';

  // Otro RUC invalida el representante elegido: hay que volver a buscar
  const cambiarRuc = (e) => {
    const ruc = soloDigitos(e.target.value, 11);
    if (ruc === f.ruc) return;
    setF((p) => ({ ...p, ruc, rep_dni: '', rep_nombres: '', rep_apellidos: '', declara: false }));
    setEmpresaSunat({ ruc: '', estado: '', condicion: '' });
    setReps([]);
    setRepManual(false);
    setAviso((a) => ({ ...a, rep_dni: '' }));
    setExiste(null);
    if (ruc.length === 11) comprobarYBuscar('ruc', ruc);   // con los 11 dígitos se busca solo en SUNAT
  };

  // Llena el representante elegido; nombres y apellidos exactos desde su DNI
  async function usarRepresentante(r) {
    const partes = partirNombre(r.nombre);
    setF((p) => ({ ...p, rep_dni: r.documento, rep_nombres: partes.nombres, rep_apellidos: partes.apellidos }));
    setAviso((a) => ({ ...a, rep_dni: '' }));
    try {
      const d = leerDni(await consultarDni(r.documento));
      setF((p) => (p.rep_dni === r.documento ? { ...p, rep_nombres: d.nombres, rep_apellidos: d.apellidos } : p));
    } catch { /* se queda con el nombre de SUNAT, que se puede corregir a mano */ }
  }

  async function buscar(clave, valor) {
    setAviso((a) => ({ ...a, [clave]: '' }));
    setBuscando(clave);
    try {
      if (clave === 'dni' || clave === 'rep_dni') {
        const num = valor ?? f[clave];
        if (!/^\d{8}$/.test(num)) throw new Error('El DNI debe tener 8 dígitos');
        const r = leerDni(await consultarDni(num));
        const pre = clave === 'dni' ? '' : 'rep_';
        // si mientras tanto cambió el DNI, esta respuesta ya no sirve
        setF((p) => (p[clave] === num ? { ...p, [`${pre}nombres`]: r.nombres, [`${pre}apellidos`]: r.apellidos } : p));
        if (clave === 'dni') setDniReniec(num);
      } else {
        const ruc = valor ?? f.ruc;
        if (!/^20\d{9}$/.test(ruc)) throw new Error('El RUC de una empresa tiene 11 dígitos y empieza con 20');
        if (problemaRuc(ruc)) throw new Error(problemaRuc(ruc));
        setReps([]);
        const r = leerRuc(await consultarRuc(ruc));
        setEmpresaSunat({ ruc, estado: r.estado, condicion: r.condicion });
        setF((p) => (p.ruc !== ruc ? p : {   // si mientras tanto cambió el RUC, esta respuesta ya no sirve
          ...p,
          razon_social: r.razon_social,
          direccion: p.direccion || r.direccion,
        }));
        const validos = (r.representantes || []).filter(conDni);
        setReps(validos);
        setRepManual(!validos.length);
        if (validos.length) {
          await usarRepresentante(preferido(validos));
        } else {
          setF((p) => ({ ...p, rep_dni: '', rep_nombres: '', rep_apellidos: '' }));
          setAviso((a) => ({
            ...a,
            rep_dni: r.representantes === null
              ? 'No se pudo consultar el representante legal en SUNAT. Escríbelo a mano.'
              : 'SUNAT no tiene un representante legal con DNI para este RUC. Escríbelo a mano.',
          }));
        }
      }
    } catch (e) {
      // Si SUNAT no respondió por un RUC válido, no se puede comprobar el representante
      if (clave === 'ruc' && /^20\d{9}$/.test(valor ?? f.ruc)) setRepManual(true);
      const sinDatos = e.message === 'Sin resultados';
      const num = valor ?? f[clave];
      // RENIEC no respondió por un DNI válido: se permite escribir el nombre completo a mano
      if (clave === 'dni' && /^\d{8}$/.test(num)) setDniManual(num);
      setAviso((a) => ({
        ...a,
        [clave]: clave === 'dni' && /^\d{8}$/.test(num)
          ? `${sinDatos ? 'RENIEC no tiene datos para este DNI' : e.message.replace(/\.$/, '')}. Escribe los nombres y los dos apellidos completos, tal como en el DNI.`
          : sinDatos ? 'No se encontraron datos. Escríbelos a mano.' : e.message,
      }));
    } finally {
      setBuscando('');
    }
  }

  const yaEsCliente = !!existe && existe.doc === (esEmpresa ? f.ruc : f.dni);

  function validar() {
    if (yaEsCliente) return existe.sede
      ? `Ya es cliente de la sede ${nombreSede(sedes, existe.sede)}: no se registra de nuevo.`
      : 'Ya es cliente: no se registra de nuevo.';
    if (esEmpresa) {
      if (!/^20\d{9}$/.test(f.ruc)) return 'El RUC debe tener 11 dígitos y empezar con 20.';
      if (problemaRuc(f.ruc)) return `${problemaRuc(f.ruc)}.`;
      // A una empresa no se le presta sin confirmar en SUNAT que existe y está activa
      if (empresaSunat.ruc !== f.ruc || !empresaSunat.estado)
        return 'Busca el RUC: la empresa se registra solo si SUNAT confirma que está activa.';
      if (empresaSunat.estado !== 'ACTIVO')
        return `La empresa está ${empresaSunat.estado} en SUNAT: no se puede registrar como cliente.`;
      if (!f.razon_social.trim()) return 'Falta la razón social.';
      if (!repManual && !reps.some((r) => r.documento === f.rep_dni))
        return 'Busca el RUC y elige uno de los representantes registrados en SUNAT.';
      if (!/^\d{8}$/.test(f.rep_dni)) return 'El DNI del representante debe tener 8 dígitos.';
      if (!f.rep_nombres.trim() || !f.rep_apellidos.trim())
        return 'Faltan los nombres o apellidos del representante.';
    } else {
      if (!/^\d{8}$/.test(f.dni)) return 'El DNI debe tener 8 dígitos.';
      if (!nombreDeReniec && !nombreAMano) return 'Busca el DNI: el nombre completo se trae de RENIEC.';
      if (!f.nombres.trim() || !f.apellidos.trim()) return 'Faltan los nombres o apellidos.';
      if (nombreAMano && f.apellidos.trim().split(/\s+/).length < 2)
        return 'Escribe los dos apellidos (paterno y materno), tal como en el DNI.';
      if (f.tiene_ruc && rucSunat.estado !== 'ok') return 'Espera a que SUNAT confirme el RUC, o desmarca "Tiene RUC".';
    }
    if (!telefonoValido(f.telefono)) return 'El teléfono es obligatorio y debe tener 9 dígitos.';
    if (f.correo && !/^\S+@\S+\.\S+$/.test(f.correo)) return 'El correo no es válido.';
    if (eligeSede && !sede) return 'Elige la sede del cliente.';
    if (!eligeSede && !perfil?.sede) return 'Tu usuario no tiene sede asignada. Pide al administrador que te asigne una.';
    if (!f.declara) return 'El cliente debe aceptar la declaración jurada de que sus datos son verdaderos.';
    return '';
  }

  async function guardar(e) {
    e.preventDefault();
    setError('');
    const problema = validar();
    if (problema) return setError(problema);

    setGuardando(true);
    try {
      const contacto = {
        telefono: f.telefono.trim() || null,
        correo: f.correo.trim() || null,
        direccion: f.direccion.trim() || null,
        // sin sede explícita, la base usa la del usuario
        ...(eligeSede ? { sede } : {}),
      };
      let fila;
      let avisoRep = '';

      if (esEmpresa) {
        // El representante es una persona con DNI único: se crea si no existe y,
        // si ya existe, se reutiliza tal cual (no se sobrescriben sus datos).
        const nombres = f.rep_nombres.trim();
        const apellidos = f.rep_apellidos.trim();
        const { error: eIns } = await supabase
          .from('representantes')
          .upsert({ dni: f.rep_dni, nombres, apellidos }, { onConflict: 'dni', ignoreDuplicates: true });
        if (eIns) throw eIns;

        const { data: rep, error: eRep } = await supabase
          .from('representantes')
          .select('id, nombres, apellidos')
          .eq('dni', f.rep_dni)
          .single();
        if (eRep) throw eRep;

        if (rep.nombres !== nombres || rep.apellidos !== apellidos) {
          avisoRep = `El DNI ${f.rep_dni} ya estaba registrado como representante a nombre de `
            + `${rep.apellidos} ${rep.nombres}. Se usaron esos datos, no los que escribiste.`;
        }

        fila = {
          tipo: 'juridica',
          ruc: f.ruc,
          razon_social: f.razon_social.trim(),
          representante_id: rep.id,
          ...contacto,
        };
      } else {
        fila = {
          tipo: 'natural',
          dni: f.dni,
          nombres: f.nombres.trim(),
          apellidos: f.apellidos.trim(),
          // persona con negocio: su RUC 10 se forma con el DNI (37_factura_persona_con_ruc.sql)
          ruc: f.tiene_ruc ? rucDeDni(f.dni) : null,
          ...contacto,
        };
      }

      const { data, error: eCli } = await supabase
        .from('clientes')
        .insert(fila)
        .select('id, nombre_mostrar')
        .single();
      if (eCli) throw eCli;

      setCreado({ ...data, avisoRep });
    } catch (err) {
      if (err.code === '23505') {
        setError(esEmpresa
          ? 'Ya existe un cliente con ese RUC (puede estar registrado en otra sede).'
          : 'Ya existe un cliente con ese DNI (puede estar registrado en otra sede).');
      } else if (err.code === '42501') {
        setError('Tu rol no tiene permiso para registrar clientes.');
      } else {
        setError(err.message || 'No se pudo guardar el cliente.');
      }
    } finally {
      setGuardando(false);
    }
  }

  function otro() {
    setF(VACIO);
    setAviso({});
    setReps([]);
    setRepManual(false);
    setError('');
    setCreado(null);
  }

  if (creado) {
    return (
      <div className="pagina">
        <h1>Cliente registrado</h1>
        <div className="alerta alerta-ok">
          <strong>{creado.nombre_mostrar}</strong> quedó registrado correctamente.
        </div>
        {creado.avisoRep && <div className="alerta alerta-aviso">{creado.avisoRep}</div>}
        <div className="acciones">
          {/* lo siguiente suele ser darle su préstamo: el formulario se abre con este cliente */}
          <Link className="btn btn-auto" to="/prestamos/nuevo" state={{ clienteId: creado.id }}>Registrar préstamo</Link>
          <button className="btn btn-sec btn-auto" onClick={otro}>Registrar otro cliente</button>
          <Link className="btn btn-sec btn-auto" to={`/clientes/${creado.id}`}>Ver detalle</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="pagina">
      <div className="cabecera-pagina">
        <div>
          <h1>Registrar cliente</h1>
          <p className="suave">Persona natural o empresa. Los datos se completan con el documento.</p>
        </div>
      </div>

      <form onSubmit={guardar} noValidate className="tarjeta">
        <div className="segmentado" role="group" aria-label="Tipo de cliente">
          <button type="button" className={!esEmpresa ? 'activo' : ''}
            onClick={() => setF((p) => ({ ...p, tipo: 'natural' }))}>Persona natural</button>
          <button type="button" className={esEmpresa ? 'activo' : ''}
            onClick={() => setF((p) => ({ ...p, tipo: 'juridica' }))}>Empresa</button>
        </div>

        {!esEmpresa ? (
          <section className="bloque">
            <h2>Datos de la persona</h2>
            <Busqueda clave="dni" valor={f.dni} max={8} etiqueta="DNI" placeholder="8 dígitos"
              onChange={cambiarDni} onBuscar={comprobarYBuscar} buscando={buscando} aviso={aviso} />
            {yaEsCliente && <AvisoYaCliente existe={existe} sedes={sedes} />}
            <div className="grid-2">
              <div className="campo">
                <label htmlFor="nombres">Nombres</label>
                <input id="nombres" value={f.nombres} onChange={set('nombres')} readOnly={!nombreAMano}
                  placeholder={nombreAMano ? 'Todos los nombres' : 'Se llena con el DNI'} />
              </div>
              <div className="campo">
                <label htmlFor="apellidos">Apellidos</label>
                <input id="apellidos" value={f.apellidos} onChange={set('apellidos')} readOnly={!nombreAMano}
                  placeholder={nombreAMano ? 'Paterno y materno' : 'Se llena con el DNI'} />
              </div>
            </div>
            {nombreDeReniec && f.nombres && (
              <p className="ayuda txt-ok">
                Nombre completo según RENIEC: {f.nombres} {f.apellidos}
              </p>
            )}
            <label className="check">
              <input type="checkbox" checked={f.tiene_ruc} disabled={rucSunat.estado === 'buscando'}
                onChange={(e) => marcarRuc(e.target.checked)} />
              {' '}Tiene RUC (persona con negocio): podrá pedir factura
            </label>
            {rucSunat.estado === 'buscando' && (
              <p className="ayuda">Consultando en SUNAT el RUC {rucDeDni(f.dni)}…</p>
            )}
            {rucSunat.estado === 'ok' && f.tiene_ruc && (
              <p className="ayuda txt-ok">
                RUC <strong>{rucDeDni(f.dni)}</strong> verificado en SUNAT: {rucSunat.datos.nombre} · {rucSunat.datos.estado}
                {rucSunat.datos.condicion && ` · ${rucSunat.datos.condicion}`}
              </p>
            )}
            {rucSunat.estado === 'ok' && f.tiene_ruc && rucSunat.datos.condicion && rucSunat.datos.condicion !== 'HABIDO' && (
              <p className="ayuda ayuda-aviso">Ojo: SUNAT lo tiene como {rucSunat.datos.condicion}.</p>
            )}
            {rucSunat.estado === 'error' && <p className="ayuda ayuda-aviso">{rucSunat.msg}</p>}
          </section>
        ) : (
          <>
            <section className="bloque">
              <h2>Datos de la empresa</h2>
              <Busqueda clave="ruc" valor={f.ruc} max={11} etiqueta="RUC" placeholder="Empieza con 20"
                onChange={cambiarRuc} onBuscar={comprobarYBuscar} buscando={buscando} aviso={aviso} />
              {yaEsCliente && <AvisoYaCliente existe={existe} sedes={sedes} />}
              <div className="campo">
                <label htmlFor="razon_social">Razón social</label>
                <input id="razon_social" value={f.razon_social} onChange={set('razon_social')}
                  readOnly={empresaSunat.ruc === f.ruc && !!empresaSunat.estado} />
              </div>
              {empresaSunat.ruc === f.ruc && empresaSunat.estado === 'ACTIVO' && (
                <p className={`ayuda ${empresaSunat.condicion && empresaSunat.condicion !== 'HABIDO' ? 'txt-error' : 'txt-ok'}`}>
                  SUNAT: {empresaSunat.estado}{empresaSunat.condicion && ` · ${empresaSunat.condicion}`}
                  {empresaSunat.condicion && empresaSunat.condicion !== 'HABIDO'
                    && '. Ojo: SUNAT no la ubica en su domicilio fiscal; evalúa bien antes de prestarle.'}
                </p>
              )}
              {empresaSunat.ruc === f.ruc && empresaSunat.estado && empresaSunat.estado !== 'ACTIVO' && (
                <div className="alerta alerta-error" role="alert">
                  La empresa está <strong>{empresaSunat.estado}</strong> en SUNAT: no se puede registrar como cliente.
                </div>
              )}
            </section>

            <section className="bloque">
              <h2>Representante legal</h2>
              <p className="suave chico">
                {repManual
                  ? 'Persona que firma el contrato en nombre de la empresa.'
                  : 'Persona que firma el contrato en nombre de la empresa. Sale de SUNAT al buscar el RUC y no se puede cambiar por otra.'}
              </p>
              {reps.length > 1 && (
                <div className="campo">
                  <label htmlFor="rep_sunat">Representantes registrados en SUNAT ({reps.length})</label>
                  <select id="rep_sunat" value={f.rep_dni}
                    onChange={(e) => { const r = reps.find((x) => x.documento === e.target.value); if (r) usarRepresentante(r); }}>
                    {reps.map((r) => (
                      <option key={r.documento} value={r.documento}>{r.nombre} · {r.cargo || 'sin cargo'}</option>
                    ))}
                  </select>
                </div>
              )}
              {repManual ? (
                <Busqueda clave="rep_dni" valor={f.rep_dni} max={8} etiqueta="DNI del representante" placeholder="8 dígitos"
                  onChange={set('rep_dni', 8)} onBuscar={buscar} buscando={buscando} aviso={aviso} />
              ) : (
                <div className="campo">
                  <label htmlFor="rep_dni">DNI del representante</label>
                  <input id="rep_dni" readOnly value={f.rep_dni} placeholder="Busca el RUC primero" />
                </div>
              )}
              <div className="grid-2">
                <div className="campo">
                  <label htmlFor="rep_nombres">Nombres</label>
                  <input id="rep_nombres" readOnly={!repManual} value={f.rep_nombres} onChange={set('rep_nombres')} />
                </div>
                <div className="campo">
                  <label htmlFor="rep_apellidos">Apellidos</label>
                  <input id="rep_apellidos" readOnly={!repManual} value={f.rep_apellidos} onChange={set('rep_apellidos')} />
                </div>
              </div>
            </section>
          </>
        )}

        {eligeSede && (
          <section className="bloque">
            <h2>Sede</h2>
            <div className="campo">
              <label htmlFor="sede_cliente">Sede donde se atiende al cliente</label>
              <SelectorSede id="sede_cliente" className="" todas={false} valor={sede} onChange={setSede} />
            </div>
          </section>
        )}

        <section className="bloque">
          <h2>Contacto</h2>
          <div className="grid-2">
            <div className="campo">
              <label htmlFor="telefono">Teléfono *</label>
              <input id="telefono" type="tel" inputMode="numeric" maxLength={9} placeholder="9 dígitos, ej. 987654321"
                required value={f.telefono} onChange={set('telefono', 9)} />
            </div>
            <div className="campo">
              <label htmlFor="correo">Correo</label>
              <input id="correo" type="email" value={f.correo} onChange={set('correo')} />
            </div>
          </div>
          <div className="campo">
            <label htmlFor="direccion">Dirección</label>
            <input id="direccion" value={f.direccion} onChange={set('direccion')} />
          </div>
        </section>

        <section className="bloque declaracion-jurada">
          <h2>Declaración jurada</h2>
          <p className="chico">
            {esEmpresa
              ? <>Yo, <strong>{nombreDeclarante(f, true) || '(representante legal)'}</strong>, en representación
                  de <strong>{f.razon_social.trim() || '(la empresa)'}</strong>, con RUC <strong>{f.ruc || '—'}</strong>,</>
              : <>Yo, <strong>{nombreDeclarante(f, false) || '(nombre del cliente)'}</strong>, con
                  DNI <strong>{f.dni || '—'}</strong>,</>}
            {' '}declaro bajo juramento que los datos que entrego son verdaderos, que el teléfono, correo y dirección
            me pertenecen y que autorizo a Préstamos Castillo a usarlos para comunicarse conmigo sobre mis préstamos y cobranzas.
            Si algún dato fuera falso, asumo la responsabilidad que corresponda según ley.
          </p>
          <label className="check">
            <input type="checkbox" checked={f.declara}
              onChange={(e) => setF((p) => ({ ...p, declara: e.target.checked }))} />
            {' '}El cliente leyó y acepta la declaración jurada
          </label>
        </section>

        {error && <div className="alerta alerta-error" role="alert">{error}</div>}

        <div className="acciones">
          <button className="btn btn-auto" disabled={guardando}>
            {guardando ? 'Guardando…' : 'Guardar cliente'}
          </button>
          <Link className="btn btn-sec btn-auto" to="/clientes">Cancelar</Link>
        </div>
      </form>
    </div>
  );
}