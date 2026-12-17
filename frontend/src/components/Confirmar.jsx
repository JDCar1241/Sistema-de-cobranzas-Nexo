import { useCallback, useEffect, useRef, useState } from 'react';

// Diálogo de confirmación para acciones riesgosas o que no se pueden deshacer.
// Uso:
//   const [confirmar, dialogo] = useConfirmar();
//   if (!(await confirmar({ titulo, mensaje, detalle, accion, peligro }))) return;
//   ...y renderiza {dialogo} en la pantalla.
export function useConfirmar() {
  const [pedido, setPedido] = useState(null);
  const confirmar = useCallback((opciones) => new Promise((resolve) => setPedido({ ...opciones, resolve })), []);
  const cerrar = (valor) => {
    pedido?.resolve(valor);
    setPedido(null);
  };
  const dialogo = pedido ? <Dialogo {...pedido} onCerrar={cerrar} /> : null;
  return [confirmar, dialogo];
}

function Dialogo({ titulo, mensaje, nota, detalle, accion = 'Confirmar', cancelar = 'Cancelar', peligro = false, onCerrar }) {
  const ref = useRef(null);
  const refNo = useRef(null);
  const refSi = useRef(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // En acciones peligrosas el foco empieza en "Cancelar": un Enter apurado no confirma
    (peligro ? refNo : refSi).current?.focus();
  }, [peligro]);

  return (
    <dialog ref={ref} className="confirmar" aria-labelledby="confirmar-titulo"
      onCancel={(e) => { e.preventDefault(); onCerrar(false); }}>
      <h2 id="confirmar-titulo">{titulo}</h2>
      {mensaje && <p>{mensaje}</p>}
      {detalle?.length > 0 && (
        <dl className="confirmar-detalle">
          {detalle.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      )}
      {nota && <p className="suave chico">{nota}</p>}
      <div className="acciones">
        <button ref={refSi} type="button" className={`btn btn-auto${peligro ? ' btn-peligro' : ''}`}
          onClick={() => onCerrar(true)}>{accion}</button>
        <button ref={refNo} type="button" className="btn btn-sec btn-auto" onClick={() => onCerrar(false)}>
          {cancelar}
        </button>
      </div>
    </dialog>
  );
}
