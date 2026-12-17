import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { enviarASunat, verificarRuc10 } from '../lib/api';
import { problemaRuc } from '../lib/ruc';
import { numComprobante, TIPO_COMPROBANTE } from '../lib/fmt';

// Después de pagar, el cliente pide boleta o factura (44_comprobante_despues_del_pago.sql).
//  * Empresa (RUC 20): siempre factura, con el RUC de la empresa; no elige (56).
//  * Persona natural: para factura da su RUC 10; se confirma en SUNAT que lo tiene y está activo,
//    se valida en la base y queda en su ficha (40_validar_ruc_factura.sql).
// Emitido el comprobante, se envía a SUNAT (41 y 43), sin esperar la respuesta.
// compacto: en una tabla empieza como un botón "Emitir comprobante".
export default function ElegirComprobante({ pagoId, esEmpresa, rucConocido = '', compacto = false, onEmitido }) {
  const [abierto, setAbierto] = useState(!compacto);
  const [tipoElegido, setTipo] = useState('boleta');
  const tipo = esEmpresa ? 'factura' : tipoElegido;   // la empresa está obligada a factura
  const [ruc, setRuc] = useState(rucConocido || '');
  const [emitiendo, setEmitiendo] = useState(false);
  const [error, setError] = useState('');
  const [emitido, setEmitido] = useState(null);

  const pideRuc = tipo === 'factura' && !esEmpresa;
  const errorRuc = ruc.length === 11 ? problemaRuc(ruc) || (ruc.startsWith('10') ? '' : 'Una persona natural tiene RUC 10') : '';
  // El RUC 10 bien formado se consulta en SUNAT: ¿la persona realmente lo tiene?
  const [sunat, setSunat] = useState({ ruc: '', estado: '', datos: null, msg: '' });
  const formaOk = pideRuc && ruc.length === 11 && !errorRuc;
  useEffect(() => {
    if (!formaOk) return;
    let cancelado = false;
    setSunat({ ruc, estado: 'buscando', datos: null, msg: '' });
    verificarRuc10(ruc)
      .then((d) => !cancelado && setSunat(d.activo
        ? { ruc, estado: 'ok', datos: d, msg: '' }
        : { ruc, estado: 'error', datos: d, msg: `El RUC está ${d.estado || 'sin estado'} en SUNAT: no puede recibir facturas. Emite boleta.` }))
      .catch((e) => !cancelado && setSunat({ ruc, estado: 'error', datos: null, msg: `${e.message}.` }));
    return () => { cancelado = true; };
  }, [formaOk, ruc]);
  const rucOk = formaOk && sunat.ruc === ruc && sunat.estado === 'ok';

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
      {esEmpresa ? (
        !compacto && <strong className="chico">Comprobante: factura</strong>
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
      {pideRuc && (
        <div className="campo elegir-ruc">
          <label htmlFor={`ruc-${pagoId}`}>RUC del cliente (10 + su DNI)</label>
          <input id={`ruc-${pagoId}`} inputMode="numeric" maxLength={11} placeholder="10XXXXXXXXX" value={ruc}
            autoComplete="off" onChange={(e) => setRuc(e.target.value.replace(/\D/g, ''))} />
          {ruc.length > 0 && ruc.length < 11 && <p className="ayuda ayuda-aviso">El RUC tiene 11 dígitos.</p>}
          {errorRuc && <p className="ayuda ayuda-aviso">{errorRuc}.</p>}
          {formaOk && sunat.ruc === ruc && sunat.estado === 'buscando' && <p className="ayuda">Consultando en SUNAT…</p>}
          {formaOk && sunat.ruc === ruc && sunat.estado === 'ok' && (
            <p className="ayuda txt-ok">Verificado en SUNAT: {sunat.datos.nombre} · {sunat.datos.estado}{sunat.datos.condicion && ` · ${sunat.datos.condicion}`}</p>
          )}
          {formaOk && sunat.ruc === ruc && sunat.estado === 'error' && <p className="ayuda ayuda-aviso">{sunat.msg}</p>}
          <p className="ayuda">Se confirma en SUNAT y queda guardado en la ficha del cliente para sus próximas facturas.</p>
        </div>
      )}
      {esEmpresa && <p className="ayuda">Una empresa (RUC 20) está obligada a recibir factura: va con su RUC.</p>}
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
