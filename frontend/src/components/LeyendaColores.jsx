// Explica qué significa cada color de vencimiento
export default function LeyendaColores() {
  return (
    <ul className="leyenda-colores" aria-label="Significado de los colores">
      <li><span className="punto punto-rojo" /> Moroso</li>
      <li><span className="punto punto-amarillo" /> Vence hoy</li>
      <li><span className="punto punto-verde" /> Vence esta semana</li>
      <li><span className="punto punto-negro" /> Vence después</li>
      <li><span className="punto punto-pagado" /> Pagado</li>
    </ul>
  );
}
