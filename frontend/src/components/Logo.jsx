// Marca de Préstamos Castillo: una "C" cuyo trazo termina en un nodo.
export default function Logo({ tamano = 36, texto = true, claro = false, className = '' }) {
  return (
    <span className={`logo ${claro ? 'logo-claro' : ''} ${className}`}>
      <svg width={tamano} height={tamano} viewBox="0 0 64 64" role="img" aria-label="Préstamos Castillo">
        <rect width="64" height="64" rx="14" fill="#253745" />
        <path d="M44 21.5A15 15 0 1 0 44 42.5" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" />
        <circle cx="44" cy="21.5" r="5" fill="#9ba8ab" />
      </svg>
      {texto && <span className="logo-texto">Préstamos Castillo</span>}
    </span>
  );
}
