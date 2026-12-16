import { useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { numComprobante, TIPO_COMPROBANTE } from '../lib/fmt';

// Después de pagar, el cliente pide boleta o factura (40_comprobante_despues_del_pago.sql).
//  * Empresa: la factura lleva el RUC de la empresa.
//  * Persona natural: para factura da su RUC 10 en ese momento (solo para esa factura).
// compacto: en una tabla empieza como un botón "Emitir comprobante".
export default function ElegirComprobante({ pagoId, esEmpresa, rucConocido = '', compacto = false, onEmitido }) {
  const [abierto, setAbierto] = useState(!compacto);
  const [tipo, setTipo] = useState(esEmpresa ? 'factura' : 'boleta');
  const [ruc, setRuc] = useState(rucConocido || '');
  const [emitiendo, setEmitiendo] = useState(false);
  const [error, setError] = useState('');
  const [emitido, setEmitido] = useState(null);

  const pideRuc = tipo === 'factura' && !esEmpresa;
  const rucOk = /^10\d{9}$/.test(ruc);

  async function emitir() {
    if (emitiendo || (pideRuc && !rucOk)) return;
    setEmitiendo(true); setError('');
    const { data: id, error: e } = await supabase.rpc('emitir_comprobante_de_pago', {
      p_pago_id: pagoId, p_tipo: tipo, p_ruc: pideRuc ? ruc : null,
    });
    if (e) {
      setEmitiendo(false);
      return setError(e.code === '42501' ? 'Tu rol no puede emitir comprobantes de este pago.' : e.message);
    }
    const { data: c } = await supabase.from('comprobantes').select('id, tipo, serie, numero').eq('id', id).maybeSingle();
    setEmitiendo(false);
    setEmitido(c);
    onEmitido?.(c);
  }

  if (emitido) {
    return (
      <Link className={compacto ? 'enlace-cliente' : 'btn btn-auto btn-chico'} to={`/comprobantes/${emitido.id}`}>
        {compacto ? '' : 'Ver '}{TIPO_COMPROBANTE[emitido.tipo]} {numComprobante(emitido)}
      </Link>
    );
  }
  if (!abierto) {
    return (
      <button type="button" className="btn-enlace chico" onClick={() => setAbierto(true)}>Emitir comprobante</button>
    );
  }

  return (
    <div className={`elegir-comprobante${compacto ? ' compacto' : ''}`}>
      {!compacto && <strong className="chico">¿Qué comprobante pide el cliente?</strong>}
      <div className="segmentado" role="group" aria-label="Tipo de comprobante">
        {['boleta', 'factura'].map((t) => (
          <button key={t} type="button" className={tipo === t ? 'activo' : ''} onClick={() => { setTipo(t); setError(''); }}>
            {TIPO_COMPROBANTE[t]}
          </button>
        ))}
      </div>
      {pideRuc && (
        <div className="campo elegir-ruc">
          <label htmlFor={`ruc-${pagoId}`}>RUC del cliente (10 + su DNI)</label>
          <input id={`ruc-${pagoId}`} inputMode="numeric" maxLength={11} placeholder="10XXXXXXXXX" value={ruc}
            autoComplete="off" onChange={(e) => setRuc(e.target.value.replace(/\D/g, ''))} />
          {ruc.length > 0 && !rucOk && <p className="ayuda ayuda-aviso">Empieza con 10 y tiene 11 dígitos.</p>}
          <p className="ayuda">Solo se usa en esta factura: no se guarda en la ficha del cliente.</p>
        </div>
      )}
      {tipo === 'factura' && esEmpresa && <p className="ayuda">Con el RUC de la empresa.</p>}
      <div className="elegir-acciones">
        <button type="button" className="btn btn-auto btn-chico" disabled={emitiendo || (pideRuc && !rucOk)} onClick={emitir}>
          {emitiendo ? 'Emitiendo…' : `Emitir ${TIPO_COMPROBANTE[tipo].toLowerCase()}`}
        </button>
        {compacto && <button type="button" className="btn-enlace chico" onClick={() => setAbierto(false)}>Cancelar</button>}
      </div>
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
    </div>
  );
}
