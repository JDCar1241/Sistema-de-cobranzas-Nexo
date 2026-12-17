import { useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { enviarASunat } from '../lib/api';
import { numComprobante, TIPO_COMPROBANTE } from '../lib/fmt';

// Después de pagar, el cliente pide boleta o factura (44_comprobante_despues_del_pago.sql).
//  * Empresa (RUC 20): siempre factura, con el RUC de la empresa; no elige (56).
//  * Persona sin RUC en su ficha (no se marcó "Tiene RUC"): solo boleta (60).
//  * Persona con RUC: boleta o factura; la factura va con el RUC de su ficha y no se cambia (60).
// Emitido el comprobante, se envía a SUNAT (41 y 43), sin esperar la respuesta.
// compacto: en una tabla empieza como un botón "Emitir comprobante".
export default function ElegirComprobante({ pagoId, esEmpresa, rucConocido = '', compacto = false, onEmitido }) {
  const [abierto, setAbierto] = useState(!compacto);
  const [tipoElegido, setTipo] = useState('boleta');
  const ruc = rucConocido || '';
  const tieneRuc = !!ruc;
  // la empresa está obligada a factura; sin RUC, solo boleta
  const tipo = esEmpresa ? 'factura' : tieneRuc ? tipoElegido : 'boleta';
  const [emitiendo, setEmitiendo] = useState(false);
  const [error, setError] = useState('');
  const [emitido, setEmitido] = useState(null);

  async function emitir() {
    if (emitiendo) return;
    setEmitiendo(true); setError('');
    const { data: id, error: e } = await supabase.rpc('emitir_comprobante_de_pago', {
      p_pago_id: pagoId, p_tipo: tipo, p_ruc: null,
    });
    if (e) {
      setEmitiendo(false);
      return setError(e.code === '42501' ? 'Tu rol no puede emitir comprobantes de este pago.' : e.message);
    }
    if (id) enviarASunat(id).catch(() => {});   // boleta o factura a SUNAT, sin esperar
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
      {esEmpresa || !tieneRuc ? (
        !compacto && <strong className="chico">Comprobante: {TIPO_COMPROBANTE[tipo].toLowerCase()}</strong>
      ) : (
        <>
          {!compacto && <strong className="chico">¿Qué comprobante pide el cliente?</strong>}
          <div className="segmentado" role="group" aria-label="Tipo de comprobante">
            {['boleta', 'factura'].map((t) => (
              <button key={t} type="button" className={tipo === t ? 'activo' : ''} onClick={() => { setTipo(t); setError(''); }}>
                {TIPO_COMPROBANTE[t]}
              </button>
            ))}
          </div>
        </>
      )}
      {esEmpresa && <p className="ayuda">Una empresa (RUC 20) está obligada a recibir factura: va con su RUC{ruc && ` ${ruc}`}.</p>}
      {!esEmpresa && !tieneRuc && (
        <p className="ayuda">El cliente no tiene RUC registrado: solo se le emite boleta.</p>
      )}
      {!esEmpresa && tieneRuc && tipo === 'factura' && (
        <p className="ayuda">La factura va con el RUC de su ficha: <strong>{ruc}</strong>.</p>
      )}
      <div className="elegir-acciones">
        <button type="button" className="btn btn-auto btn-chico" disabled={emitiendo} onClick={emitir}>
          {emitiendo ? 'Emitiendo…' : `Emitir ${TIPO_COMPROBANTE[tipo].toLowerCase()}`}
        </button>
        {compacto && <button type="button" className="btn-enlace chico" onClick={() => setAbierto(false)}>Cancelar</button>}
      </div>
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}
    </div>
  );
}
