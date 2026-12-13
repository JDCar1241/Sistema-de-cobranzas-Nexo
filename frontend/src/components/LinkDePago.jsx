import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../lib/api';
import { supabase } from '../lib/supabase';
import { soles, fecha, numeroWhatsapp } from '../lib/fmt';

const mensaje = (e) =>
  `Hola, le saluda Nexo. Le enviamos el link para pagar la cuota ${e.cuota_numero} de su préstamo ` +
  `${e.prestamo_codigo} por ${soles(e.importe)}` +
  (e.mora > 0 ? ` (incluye ${soles(e.mora)} de mora por atraso)` : '') + `:\n\n${e.url}\n\n` +
  `Puede pagar con Yape u otros medios de Mercado Pago. El link vence el ${fecha(e.vence_at)}` +
  (e.mora > 0 ? ' a medianoche, porque la mora aumenta cada día.' : '.');

// QR del link: el monto ya va fijado en Mercado Pago, el cliente no lo puede cambiar
function QrDelLink({ enlace }) {
  const [img, setImg] = useState('');
  useEffect(() => {
    let vivo = true;
    QRCode.toDataURL(enlace.url, { width: 440, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#2b0a33' } })
      .then((d) => { if (vivo) setImg(d); })
      .catch(() => setImg(''));
    return () => { vivo = false; };
  }, [enlace.url]);
  if (!img) return null;
  return (
    <div className="yape-qr qr-link">
      <img src={img} alt={`QR para pagar ${soles(enlace.importe)}`} width="200" height="200" />
      <div className="yape-qr-txt">
        <span className="yape-qr-marca">Paga con Yape</span>
        <span className="yape-qr-monto">Monto: <strong>{soles(enlace.importe)}</strong></span>
        <ol className="qr-pasos chico">
          <li>Escanea el QR con la cámara del celular.</li>
          <li>En Mercado Pago, elige <strong>Yape</strong> e ingresa tu celular.</li>
          <li>Ingresa el código de aprobación que aparece en tu app Yape.</li>
        </ol>
        <span className="chico">El pago se registra solo en Nexo y el cliente recibe su constancia.</span>
        <a className="btn-enlace chico" href={img}
          download={`qr-${enlace.prestamo_codigo}-cuota-${enlace.cuota_numero}.png`}>Descargar QR</a>
      </div>
    </div>
  );
}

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
          <strong>QR y link de pago</strong>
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
          <QrDelLink enlace={enlace} />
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
