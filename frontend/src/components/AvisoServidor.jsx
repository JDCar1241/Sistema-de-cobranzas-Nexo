import { useEffect, useState } from 'react';
import { alDespertarServidor, despertarServidor } from '../lib/api';

// Aviso flotante mientras el backend (plan gratuito de Render) despierta.
// Al montarse también le avisa al servidor para que vaya despertando desde ya.
export default function AvisoServidor() {
  const [despertando, setDespertando] = useState(false);

  useEffect(() => {
    despertarServidor();
    return alDespertarServidor(setDespertando);
  }, []);

  if (!despertando) return null;
  return (
    <div className="aviso-servidor" role="status" aria-live="polite">
      <span className="aviso-servidor-giro" aria-hidden="true" />
      <span>
        <strong>El servidor está despertando…</strong>
        <span className="aviso-servidor-sub">Puede tardar hasta un minuto. Seguimos intentando solos.</span>
      </span>
    </div>
  );
}
