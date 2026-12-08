import { useSedes } from '../lib/sedes';

// Filtro de sede para gerente y administrador ('' = todas las sedes)
export default function SelectorSede({ valor, onChange, todas = true, id = 'filtro-sede', className = 'selector-sede' }) {
  const sedes = useSedes();
  return (
    <select id={id} className={className} value={valor} onChange={(e) => onChange(e.target.value)}
      aria-label="Sede">
      {todas ? <option value="">Todas las sedes</option> : <option value="" disabled>Elige una sede</option>}
      {sedes.map((s) => <option key={s.codigo} value={s.codigo}>{s.nombre}</option>)}
    </select>
  );
}
