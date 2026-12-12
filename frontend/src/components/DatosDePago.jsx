import { EMPRESA, YAPE, CUENTAS_TRANSFERENCIA } from '../config/empresa';
import { soles } from '../lib/fmt';

// QR de Yape de la empresa: el cliente lo escanea desde su app y dicta el N.º de operación
export function YapeQR({ importe }) {
  return (
    <div className="yape-qr">
      <img src={YAPE.qr} alt={`QR de Yape de ${YAPE.titular}`} width="168" height="168" />
      <div className="yape-qr-txt">
        <span className="yape-qr-marca">Yape</span>
        <strong>{YAPE.titular}</strong>
        <span>Celular {YAPE.numero}</span>
        {importe > 0 && <span className="yape-qr-monto">Monto a yapear: <strong>{soles(importe)}</strong></span>}
        <span className="chico">
          El cliente escanea el QR con su app Yape, paga y te dicta el <strong>N.º de operación</strong> que aparece en su constancia.
        </span>
        {YAPE.prueba && <span className="chico yape-qr-prueba">QR de prueba (datos ficticios)</span>}
      </div>
    </div>
  );
}

// Cuentas de la empresa para transferencias
export function CuentasTransferencia() {
  return (
    <div className="cuentas-banco">
      {CUENTAS_TRANSFERENCIA.map((c) => (
        <div key={c.banco} className="cuenta-banco">
          <strong>{c.banco}</strong>
          <span>Cuenta {c.cuenta}</span>
          <span className="suave chico">CCI {c.cci}</span>
        </div>
      ))}
      <p className="suave chico">
        A nombre de {EMPRESA.razonSocial} (cuentas de prueba). Pide al cliente el N.º de operación de su transferencia.
      </p>
    </div>
  );
}
