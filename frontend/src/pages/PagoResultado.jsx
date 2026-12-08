import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Logo from '../components/Logo.jsx';
import { api } from '../lib/api';
import { soles, fechaHora } from '../lib/fmt';

// Página pública: Mercado Pago devuelve aquí al cliente después de pagar
const TEXTOS = {
  aprobado: ['ok', '✓', '¡Pago recibido!', 'Tu pago quedó registrado. Gracias por tu puntualidad.'],
  pendiente: ['aviso', '…', 'Pago en proceso', 'Mercado Pago aún está confirmando tu pago. Se registrará apenas se apruebe; no necesitas volver a pagar.'],
  rechazado: ['error', '✕', 'El pago no se completó', 'No se realizó ningún cobro. Puedes intentarlo otra vez con el mismo link.'],
  devuelto: ['aviso', '↺', 'Pago devuelto', 'Este pago fue devuelto. Comunícate con tu asesor si tienes dudas.'],
};

export default function PagoResultado() {
  const [params] = useSearchParams();
  const pagoId = params.get('payment_id') || params.get('collection_id');
  const estadoUrl = params.get('status') || params.get('collection_status');
  const [r, setR] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!pagoId || !/^\d+$/.test(pagoId)) {
      setR({ estado: estadoUrl === 'approved' ? 'pendiente' : 'rechazado' });
      return;
    }
    api(`/pagos-en-linea/estado/${pagoId}`)
      .then(setR)
      .catch((e) => setError(e.message));
  }, [pagoId, estadoUrl]);

  const [tono, icono, titulo, texto] = TEXTOS[r?.estado] ?? [];

  return (
    <div className="pago-resultado">
      <div className="pago-resultado-caja">
        <Logo />
        {!r && !error && <p className="suave" style={{ marginTop: '1.5rem' }}>Confirmando tu pago…</p>}
        {error && (
          <>
            <div className="pago-resultado-icono aviso">!</div>
            <h1>No pudimos confirmar el pago</h1>
            <p className="suave">{error}</p>
            <p className="suave">Si el cobro aparece en tu cuenta, quedará registrado igual. Puedes cerrar esta ventana.</p>
          </>
        )}
        {r && tono && (
          <>
            <div className={`pago-resultado-icono ${tono}`}>{icono}</div>
            <h1>{titulo}</h1>
            {r.importe != null && <p className="pago-resultado-importe">{soles(r.importe)}</p>}
            {r.estado === 'aprobado' && r.fecha && <p className="suave chico">{fechaHora(r.fecha)} · Operación n.° {pagoId}</p>}
            <p className="suave">{r.revisar ? 'Recibimos tu pago. Un asesor lo revisará y se comunicará contigo.' : texto}</p>
            <p className="suave chico" style={{ marginTop: '1.25rem' }}>Ya puedes cerrar esta ventana.</p>
          </>
        )}
      </div>
    </div>
  );
}
