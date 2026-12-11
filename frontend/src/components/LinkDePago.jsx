import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { supabase } from '../lib/supabase';
import { soles, fecha, numeroWhatsapp } from '../lib/fmt';

const mensaje = (e) =>
  `Hola, le saluda Nexo. Le enviamos el link para pagar la cuota ${e.cuota_numero} de su préstamo ` +
  `${e.prestamo_codigo} por ${soles(e.importe)}` +
  (e.mora > 0 ? ` (incluye ${soles(e.mora)} de mora por atraso)` : '') + `:\n\n${e.url}\n\n` +
  `Puede pagar con Yape u otros medios de Mercado Pago. El link vence el ${fecha(e.vence_at)}` +
  (e.mora > 0 ? ' a medianoche, porque la mora aumenta cada día.' : '.');

// Genera (o reutiliza) el link de Mercado Pago de la cuota pendiente más antigua
export default function LinkDePago({ prestamoId, clienteId, telefono: telInicial, onCerrar, onEnviado }) {
  const [enlace, setEnlace] = useState(null);
  const [error, setError] = useState('');
  const [telefono, setTelefono] = useState(telInicial || '');
  const [copiado, setCopiado] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const pedido = useRef(false);

  useEffect(() => {
    if (pedido.current) return;          // en desarrollo React monta dos veces
    pedido.current = true;
    api('/pagos-en-linea/enlaces', { method: 'POST', body: { prestamo_id: prestamoId } })
      .then((e) => { setEnlace(e); if (!telInicial && e.telefono) setTelefono(e.telefono); })
      .catch((e) => setError(e.message));
  }, [prestamoId, telInicial]);

  async function copiar() {
    try {
      await navigator.clipboard.writeText(enlace.url);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch { /* el campo queda seleccionable para copiarlo a mano */ }
  }

  async function registrarEnvio() {
    setEnviado(true);
    // Queda como contacto de cobranza; si falla no bloquea el envío
    await supabase.from('notificaciones').insert({
      cliente_id: clienteId,
      prestamo_id: prestamoId,
      medio: 'whatsapp',
      comentario: `Link de pago enviado: cuota ${enlace.cuota_numero} por ${soles(enlace.importe)}`,
    });
    onEnviado?.();
  }

  const wa = numeroWhatsapp(telefono);

  return (
    <div className="link-pago">
      <div className="link-pago-cab">
        <div>
          <strong>Link de pago</strong>
          {enlace && <span className="suave chico"> · Cuota {enlace.cuota_numero} · vence el {fecha(enlace.vence_at)}</span>}
        </div>
        {enlace && (
          <span className="link-pago-importe">
            {soles(enlace.importe)}
            {enlace.mora > 0 && <span className="suave chico"> (incluye {soles(enlace.mora)} de mora)</span>}
          </span>
        )}
        {onCerrar && <button type="button" className="btn-enlace chico" onClick={onCerrar}>Cerrar</button>}
      </div>

      {!enlace && !error && <p className="suave">Generando el link en Mercado Pago…</p>}
      {error && <div className="alerta alerta-error" role="alert">{error}</div>}

      {enlace && (
        <>
          <div className="link-pago-url">
            <input readOnly value={enlace.url} aria-label="Link de pago" onFocus={(e) => e.target.select()} />
            <button type="button" className="btn btn-sec btn-auto btn-chico" onClick={copiar}>
              {copiado ? 'Copiado ✓' : 'Copiar'}
            </button>
          </div>

          <div className="link-pago-envio">
            <div className="campo">
              <label htmlFor={`tel-${prestamoId}`}>Celular del cliente</label>
              <input id={`tel-${prestamoId}`} inputMode="tel" value={telefono}
                placeholder="Ej. 987654321" onChange={(e) => setTelefono(e.target.value)} />
            </div>
            <a className={`btn btn-auto btn-whatsapp${wa ? '' : ' deshabilitado'}`}
              href={wa ? `https://wa.me/${wa}?text=${encodeURIComponent(mensaje(enlace))}` : undefined}
              target="_blank" rel="noreferrer" aria-disabled={!wa}
              onClick={(e) => { if (!wa) e.preventDefault(); else registrarEnvio(); }}>
              Enviar por WhatsApp
            </a>
          </div>

          {enviado && <p className="txt-ok chico">Envío registrado como contacto de cobranza.</p>}
          {enlace.reutilizado && <p className="suave chico">Es el mismo link que ya se generó para esta cuota.</p>}
          {enlace.mora > 0 && (
            <p className="suave chico">La cuota está vencida: el link cobra la mora de hoy y vence hoy a medianoche.</p>
          )}
          <p className="suave chico">
            Cuando el cliente pague, Nexo registra el pago solo, con su constancia. Si paga más de lo que debe,
            el pago queda marcado para revisar y no se aplica.
          </p>
        </>
      )}
    </div>
  );
}
