// Supabase devuelve como máximo 1000 filas por consulta (max_rows del proyecto),
// aunque se pida un .limit() mayor. Esto trae todas las páginas.
// `construir` debe crear la consulta de nuevo en cada llamada y tener un orden
// estable (que desempate por una columna única), para no repetir ni saltar filas.
const PAGINA = 1000;

export async function traerTodo(construir) {
  const filas = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await construir().range(desde, desde + PAGINA - 1);
    if (error) return { data: null, error };
    filas.push(...data);
    if (data.length < PAGINA) return { data: filas, error: null };
  }
}
