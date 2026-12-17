import { useRef, useState } from 'react';

// Campo de fecha que siempre se ve y se escribe como dd/mm/aaaa, sin importar
// el idioma del navegador (el <input type="date"> nativo sale en mm/dd/aaaa
// si el navegador está en inglés). Guarda y entrega la fecha como AAAA-MM-DD,
// igual que el campo nativo: onChange recibe { target: { value } }.
// Mientras la fecha está incompleta o no es válida, entrega ''.

const aTexto = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');

function aIso(texto) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto);
  if (!m) return '';
  const [, d, mes, a] = m;
  const f = new Date(Date.UTC(+a, +mes - 1, +d));
  if (f.getUTCFullYear() !== +a || f.getUTCMonth() !== +mes - 1 || f.getUTCDate() !== +d) return '';
  return `${a}-${mes}-${d}`;
}

// Escribe solo dígitos y pone las barras: 17122026 → 17/12/2026
function conBarras(valor) {
  const n = valor.replace(/\D/g, '').slice(0, 8);
  if (n.length <= 2) return n;
  if (n.length <= 4) return `${n.slice(0, 2)}/${n.slice(2)}`;
  return `${n.slice(0, 2)}/${n.slice(2, 4)}/${n.slice(4)}`;
}

export default function CampoFecha({ id, value, onChange, min, max, disabled }) {
  const [texto, setTexto] = useState(aTexto(value));
  const [previo, setPrevio] = useState(value);
  const calendario = useRef(null);

  // Si la fecha cambia desde afuera (p. ej. se reinicia el formulario), se muestra la nueva
  if (value !== previo) {
    setPrevio(value);
    if (value !== aIso(texto)) setTexto(aTexto(value));
  }

  const iso = aIso(texto);
  const completa = texto.length === 10;
  const problema = !completa ? ''
    : !iso ? 'Fecha no válida.'
    : min && iso < min ? `No puede ser antes del ${aTexto(min)}.`
    : max && iso > max ? `No puede ser después del ${aTexto(max)}.`
    : '';

  function emitir(t) {
    setTexto(t);
    const f = aIso(t);
    const ok = f && !(min && f < min) && !(max && f > max);
    onChange?.({ target: { value: ok ? f : '' } });
  }

  function abrirCalendario() {
    const el = calendario.current;
    if (!el) return;
    try { el.showPicker(); } catch { el.focus(); el.click(); }
  }

  return (
    <>
      <span className="campo-fecha">
        <input id={id} type="text" inputMode="numeric" autoComplete="off" placeholder="dd/mm/aaaa" maxLength={10}
          value={texto} disabled={disabled} aria-invalid={!!problema || undefined}
          onChange={(e) => emitir(conBarras(e.target.value))} />
        <button type="button" className="campo-fecha-cal" disabled={disabled}
          aria-label="Elegir en el calendario" title="Elegir en el calendario" onClick={abrirCalendario}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" />
          </svg>
        </button>
        <input ref={calendario} type="date" className="campo-fecha-nativo" tabIndex={-1} aria-hidden="true"
          value={iso || ''} min={min} max={max} onChange={(e) => emitir(aTexto(e.target.value))} />
      </span>
      {problema && <span className="ayuda txt-error">{problema}</span>}
    </>
  );
}
