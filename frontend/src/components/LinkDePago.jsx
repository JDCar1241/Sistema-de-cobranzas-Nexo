import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import { api } from '../lib/api';
import { supabase } from '../lib/supabase';
import { soles, fecha, numeroWhatsapp, numComprobante, TIPO_COMPROBANTE } from '../lib/fmt';

const mensaje = (e) =>
  `Hola, le saluda Préstamos Castillo. Le enviamos el link para pagar la cuota ${e.cuota_numero} de su préstamo ` +
  `${e.prestamo_codigo} por ${soles(e.importe)}` +
  (e.mora > 0 ? ` (incluye ${soles(e.mora)} de mora por atraso)` : '') + `:\n\n${e.url}\n\n` +
  `Puede pagar con Yape u otros medios de Mercado Pago. El link vence el ${fecha(e.vence_at)}` +
  (e.mora > 0 ? ' a medianoche, porque la mora aumenta cada día.' : '.');

const PASOS_QR = {
  yape: (
    <>
      <li>Escanea el QR con la cámara del celular.</li>
      <li>En Mercado Pago, elige <strong>Yape</strong> e ingresa tu celular.</li>
      <li>Ingresa el código de aprobación que aparece en tu app Yape.</li>
    </>
  ),
  transferencia: (
    <>
      <li>Escanea el QR con la cámara del celular o abre el link.</li>
      <li>En Mercado Pago, elige el medio de pago que prefieras.</li>
      <li>Confirma el pago: el monto ya está fijado.</li>
    </>
  ),
};
const MARCA = { yape: 'Paga con Yape', transferencia: 'Paga con Mercado Pago' };

// QR del link: el monto ya va fijado en Mercado Pago, el cliente no lo puede cambiar
function QrDelLink({ enlace, img, medio, onAmpliar }) {
  if (!img) return null;
  return (
    <div className="yape-qr qr-link">
      <img src={img} alt={`QR para pagar ${soles(enlace.importe)}`} width="200" height="200" />
      <div className="yape-qr-txt">
        <span className="yape-qr-marca">{MARCA[medio]}</span>
        <span className="yape-qr-monto">Monto: <strong>{soles(enlace.importe)}</strong></span>
        <ol className="qr-pasos chico">{PASOS_QR[medio]}</ol>
        <span className="chico">El pago se registra solo en el sistema; luego se emite su boleta o factura.</span>
        <div className="qr-acciones">
          <button type="button" className="btn btn-auto btn-chico" onClick={onAmpliar}>Pantalla completa</button>
          <a className="btn-enlace chico" href={img}
            download={`qr-${enlace.prestamo_codigo}-cuota-${enlace.cuota_numero}.png`}>Descargar QR</a>
        </div>
      </div>
    </div>
  );
}

// El QR ocupando la pantalla, para que el cliente lo escanee desde el monitor (Esc o clic fuera cierra)
function QrPantallaCompleta({ enlace, img, medio, onCerrar }) {
  useEffect(() => {
    const tecla = (e) => { if (e.key === 'Escape') onCerrar(); };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [onCerrar]);
  return (
    <div className="qr-pantalla" role="dialog" aria-modal="true" aria-label="QR para pagar" onClick={onCerrar}>
      <div className="qr-pantalla-caja" onClick={(e) => e.stopPropagation()}>
        <span className="yape-qr-marca">{MARCA[medio]}</span>
        <strong className="qr-pantalla-monto">{soles(enlace.importe)}</strong>
        <span className="suave">Cuota {enlace.cuota_numero} · Préstamo {enlace.prestamo_codigo}</span>
        <img src={img} alt={`QR para pagar ${soles(enlace.importe)}`} />
        <ol className="qr-pasos">{PASOS_QR[medio]}</ol>
        <button type="button" className="btn btn-sec btn-auto" onClick={onCerrar}>Cerrar</button>
      </div>
    </div>
  );
}

// Genera (o reutiliza) el link de Mercado Pago de la cuota pendiente más antigua.
// Con importe, cobra solo ese abono (en Pagos, el importe del medio Yape o Transferencia).
export default function LinkDePago({
  prestamoId, clienteId, telefono: telInicial, importe, medio = 'yape', onCerrar, onEnviado, onPagado,
}) {
  const [enlace, setEnlace] = useState(null);
  const [img, setImg] = useState('');
  const [ampliado, setAmpliado] = useState(false);
  const [estado, setEstado] = useState('pendiente');   // pendiente | pagado | revisar | anulado
  const [pagado, setPagado] = useState(null);
  const [verAyuda, setVerAyuda] = useState(false);     // tras 30 s sin aviso, ofrece verificar a mano
  const [verificando, setVerificando] = useState(false);
  const [aviso, setAviso] = useState('');
  const alPagar = useRef(onPagado);
  alPagar.current = onPagado;
  const [error, setError] = useState('');
  const [telefono, setTelefono] = useState(telInicial || '');
  const [copiado, setCopiado] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const pedido = useRef(false);

  useEffect(() => {
    if (pedido.current) return;          // en desarrollo React monta dos veces
    pedido.current = true;
    const body = importe != null ? { prestamo_id: prestamoId, importe } : { prestamo_id: prestamoId };
    api('/pagos-en-linea/enlaces', { method: 'POST', body })
      .then((e) => { setEnlace(e); if (!telInicial && e.telefono) setTelefono(e.telefono); })
      .catch((e) => setError(e.message));
  }, [prestamoId, telInicial, importe]);

  // Dibuja el QR del link
  useEffect(() => {
    if (!enlace?.url) return undefined;
    let vivo = true;
    QRCode.toDataURL(enlace.url, { width: 720, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#2b0a33' } })
      .then((d) => { if (vivo) setImg(d); })
      .catch(() => setImg(''));
    return () => { vivo = false; };
  }, [enlace?.url]);

  // Cada 4 s revisa si el link ya se pagó (lo marca el aviso de Mercado Pago al backend)
  const revisar = useRef(null);
  useEffect(() => {
    if (!enlace?.id) return undefined;
    let vivo = true;
    revisar.current = async () => {
      const { data } = await supabase.from('enlaces_pago').select('estado').eq('id', enlace.id).maybeSingle();
      if (!vivo || !data || data.estado === 'pendiente') return false;
      if (data.estado === 'pagado') {
        const { data: mp } = await supabase.from('pagos_mercado_pago')
          .select('pago_id, pagos(codigo, comprobante_pagos(comprobantes(id, tipo, serie, numero)))').eq('enlace_id', enlace.id).eq('estado', 'registrado')
          .limit(1).maybeSingle();
        if (!vivo) return true;
        const cp = mp?.pagos?.comprobante_pagos;
        const comprobante = (Array.isArray(cp) ? cp[0] : cp)?.comprobantes ?? null;
        const info = { importe: enlace.importe, mora: enlace.mora, pagoId: mp?.pago_id ?? null, codigo: mp?.pagos?.codigo ?? '', comprobante };
        setPagado(info);
        setAmpliado(false);
        alPagar.current?.(info);
      }
      setEstado(data.estado);
      return true;
    };
    const intervalo = setInterval(async () => { if (await revisar.current?.()) clearInterval(intervalo); }, 4000);
    const ayuda = setTimeout(() => setVerAyuda(true), 30000);
    return () => { vivo = false; clearInterval(intervalo); clearTimeout(ayuda); };
  }, [enlace?.id, enlace?.importe, enlace?.mora]);

  // Si el aviso de Mercado Pago no llegó (p. ej. el servidor dormía), se consulta a mano
  async function verificar() {
    setVerificando(true);
    setAviso('');
    try {
      const r = await api(`/pagos-en-linea/enlaces/${enlace.id}/verificar`, { method: 'POST' });
      const listo = await revisar.current?.();
      if (!listo && !r.pagos_encontrados) setAviso('Mercado Pago todavía no tiene un pago aprobado para este QR.');
    } catch (e) {
      setAviso(e.message);
    } finally {
      setVerificando(false);
    }
  }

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

      {enlace && estado === 'pagado' && (
        <div className="pago-recibido pago-recibido-chico" role="status">
          <div className="pago-recibido-check" aria-hidden="true">✓</div>
          <div>
            <strong>¡Pago recibido!</strong>
            <p>{soles(enlace.importe)} por Mercado Pago. Ya quedó registrado.</p>
            {pagado?.comprobante ? (
              <Link className="enlace-cliente" to={`/comprobantes/${pagado.comprobante.id}`}>
                Ver {TIPO_COMPROBANTE[pagado.comprobante.tipo]} {numComprobante(pagado.comprobante)}
              </Link>
            ) : (
              <span className="suave chico">Emite su boleta o factura en el historial de pagos.</span>
            )}
          </div>
        </div>
      )}
      {enlace && estado === 'anulado' && (
        <div className="alerta alerta-aviso">Este QR y su link se anularon porque la cuota cambió. Ciérralo y genera uno nuevo.</div>
      )}
      {enlace && estado === 'revisar' && (
        <div className="alerta alerta-aviso">Llegó un pago que no coincide con la cuota: quedó para revisar en el detalle del préstamo.</div>
      )}

      {enlace && estado === 'pendiente' && (
        <>
          {ampliado && img && <QrPantallaCompleta enlace={enlace} img={img} medio={medio} onCerrar={() => setAmpliado(false)} />}
          <QrDelLink enlace={enlace} img={img} medio={medio} onAmpliar={() => setAmpliado(true)} />
          {verAyuda && (
            <p className="chico">
              ¿El cliente ya pagó y no aparece?{' '}
              <button type="button" className="btn-enlace chico" disabled={verificando} onClick={verificar}>
                {verificando ? 'Verificando…' : 'Verificar con Mercado Pago'}
              </button>
              {aviso && <span className="suave"> · {aviso}</span>}
            </p>
          )}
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
            Cuando el cliente pague, el sistema registra el pago solo; luego emite su boleta o factura desde el historial. Si paga más de lo que debe,
            el pago queda marcado para revisar y no se aplica.
          </p>
        </>
      )}
    </div>
  );
}
