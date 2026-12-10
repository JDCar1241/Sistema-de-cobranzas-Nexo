import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Logo from '../components/Logo.jsx';
import { api } from '../lib/api';

// Página PÚBLICA (sin login): Libro de Reclamaciones
const PLAZO = '15 días hábiles';
const VACIO = {
  sede: '', tipo: 'reclamo',
  cliente_nombre: '', cliente_tipo_doc: 'DNI', cliente_documento: '',
  cliente_telefono: '', cliente_email: '', cliente_domicilio: '',
  servicio: '', monto_reclamado: '', detalle: '', pedido: '',
};

export default function LibroReclamaciones() {
  const [sedes, setSedes] = useState([]);
  const [f, setF] = useState(VACIO);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [codigo, setCodigo] = useState(null);

  useEffect(() => {
    api('/reclamos/sedes').then(setSedes).catch((e) => setError(e.message));
  }, []);

  const set = (campo) => (e) => setF((x) => ({ ...x, [campo]: e.target.value }));

  async function enviar(e) {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      const r = await api('/reclamos', { method: 'POST', body: f });
      setCodigo(r.codigo);
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError(err.message);
    } finally {
      setEnviando(false);
    }
  }

  if (codigo) {
    return (
      <div className="reclamo-publico">
        <div className="reclamo-caja" style={{ textAlign: 'center' }}>
          <Logo />
          <div className="pago-resultado-icono ok" style={{ margin: '1.25rem auto 0' }}>✓</div>
          <h1>Tu {f.tipo} fue registrado</h1>
          <p className="suave">Guarda este código para consultar el estado:</p>
          <p className="reclamo-codigo">{codigo}</p>
          <p>
            Te responderemos en un plazo máximo de <strong>{PLAZO}</strong> al correo{' '}
            <strong>{f.cliente_email}</strong> o al teléfono que indicaste.
          </p>
          <div className="acciones" style={{ justifyContent: 'center' }}>
            <button className="btn btn-auto" onClick={() => { setF(VACIO); setCodigo(null); }}>
              Registrar otro
            </button>
            <Link className="btn btn-sec btn-auto" to="/sedes">Volver al inicio</Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="reclamo-publico">
      <div className="reclamo-caja">
        <Logo />
        <h1>Libro de Reclamaciones</h1>
        <p className="suave">
          Registra aquí tu reclamo o queja. Te responderemos en un plazo máximo de {PLAZO}.
        </p>

        <form onSubmit={enviar}>
          <h2 className="reclamo-sec">1. Sede y tipo</h2>
          <div className="grid-2">
            <div className="campo">
              <label htmlFor="rc_sede">Sede</label>
              <select id="rc_sede" required value={f.sede} onChange={set('sede')}>
                <option value="" disabled>Elige una sede</option>
                {sedes.map((s) => <option key={s.codigo} value={s.codigo}>{s.nombre}</option>)}
              </select>
            </div>
            <div className="campo">
              <label htmlFor="rc_tipo">Tipo</label>
              <select id="rc_tipo" value={f.tipo} onChange={set('tipo')}>
                <option value="reclamo">Reclamo (disconformidad con el servicio)</option>
                <option value="queja">Queja (malestar sin relación con el servicio)</option>
              </select>
            </div>
          </div>

          <h2 className="reclamo-sec">2. Tus datos</h2>
          <div className="campo">
            <label htmlFor="rc_nombre">Nombre completo</label>
            <input id="rc_nombre" required maxLength={120} value={f.cliente_nombre} onChange={set('cliente_nombre')} />
          </div>
          <div className="grid-2">
            <div className="campo">
              <label htmlFor="rc_tdoc">Tipo de documento</label>
              <select id="rc_tdoc" value={f.cliente_tipo_doc} onChange={set('cliente_tipo_doc')}>
                <option value="DNI">DNI</option>
                <option value="CE">Carné de extranjería</option>
                <option value="PASAPORTE">Pasaporte</option>
                <option value="RUC">RUC</option>
              </select>
            </div>
            <div className="campo">
              <label htmlFor="rc_doc">Número de documento</label>
              <input id="rc_doc" required maxLength={15} value={f.cliente_documento} onChange={set('cliente_documento')} />
            </div>
          </div>
          <div className="grid-2">
            <div className="campo">
              <label htmlFor="rc_tel">Teléfono</label>
              <input id="rc_tel" type="tel" required maxLength={20} value={f.cliente_telefono} onChange={set('cliente_telefono')} />
            </div>
            <div className="campo">
              <label htmlFor="rc_mail">Correo</label>
              <input id="rc_mail" type="email" required value={f.cliente_email} onChange={set('cliente_email')} />
            </div>
          </div>
          <div className="campo">
            <label htmlFor="rc_dom">Domicilio</label>
            <input id="rc_dom" required maxLength={200} value={f.cliente_domicilio} onChange={set('cliente_domicilio')} />
          </div>

          <h2 className="reclamo-sec">3. Detalle</h2>
          <div className="grid-2">
            <div className="campo">
              <label htmlFor="rc_serv">Servicio o préstamo (opcional)</label>
              <input id="rc_serv" maxLength={200} placeholder="Ej.: Préstamo PR-000123" value={f.servicio} onChange={set('servicio')} />
            </div>
            <div className="campo">
              <label htmlFor="rc_monto">Monto reclamado en S/ (opcional)</label>
              <input id="rc_monto" type="number" min="0" step="0.01" value={f.monto_reclamado} onChange={set('monto_reclamado')} />
            </div>
          </div>
          <div className="campo">
            <label htmlFor="rc_det">¿Qué ocurrió?</label>
            <textarea id="rc_det" required rows={5} minLength={10} maxLength={2000} value={f.detalle} onChange={set('detalle')} />
          </div>
          <div className="campo">
            <label htmlFor="rc_ped">¿Qué solicitas?</label>
            <textarea id="rc_ped" required rows={3} minLength={5} maxLength={1000} value={f.pedido} onChange={set('pedido')} />
          </div>

          {error && <div className="alerta alerta-error" role="alert">{error}</div>}

          <div className="acciones">
            <button className="btn btn-auto" disabled={enviando}>{enviando ? 'Enviando…' : 'Enviar'}</button>
            <Link className="btn btn-sec btn-auto" to="/sedes">Cancelar</Link>
          </div>
        </form>
      </div>
    </div>
  );
}