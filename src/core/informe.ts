import type { Resultado } from './comparar.ts';
import type { Cambio, Nivel } from './tipos.ts';

export const TITULO: Record<Nivel, string> = { rompe: 'Rompe', cuidado: 'Con cuidado', compatible: 'Compatible' };
const NIVELES: Nivel[] = ['rompe', 'cuidado', 'compatible'];
export const contar = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

export function resumen({ cuenta }: Resultado): string {
  if (cuenta.rompe) return `${contar(cuenta.rompe, 'cambio rompe', 'cambios rompen')} a quien ya usa la API`;
  if (cuenta.cuidado) return `Nada se rompe con seguridad, pero ${contar(cuenta.cuidado, 'cambio pide', 'cambios piden')} cuidado`;
  return cuenta.compatible ? 'Todos los cambios son compatibles' : 'No hay cambios que afecten a quien usa la API';
}

export function sobreVersion({ version: v }: Resultado): string {
  const DEBE = { mayor: 'una versión mayor', menor: 'una versión menor', parche: 'una versión de parche', ninguna: 'ninguna versión nueva' };
  const de = v.antes || 'sin versión', a = v.despues || 'sin versión';
  if (v.pide === 'ninguna') return 'Las dos versiones son iguales.';
  if (v.sube === 'otra') return `Según semver, estos cambios piden ${DEBE[v.pide]}. (${de} → ${a})`;
  const cambio = de === a ? `la especificación sigue diciendo ${a}` : `pasó de ${de} a ${a}`;
  return `Según semver, estos cambios piden ${DEBE[v.pide]}, y ${cambio}${v.alcanza ? ': corresponde.' : ': se queda corta.'}`;
}

export function filtrar(r: Resultado, ignorar: string[]): Resultado {
  const fuera = (c: Cambio) => ignorar.some((x) => x === c.regla || x === `${c.regla}@${c.lugar}`);
  const cambios = r.cambios.filter((c) => !fuera(c));
  const cuenta = { rompe: 0, cuidado: 0, compatible: 0 };
  for (const c of cambios) cuenta[c.nivel]++;
  return { ...r, cambios, cuenta };
}

// Los nombres vienen de la especificación: que no se vuelvan formato, enlaces, menciones ni HTML.
const md = (t: string) => t.replace(/\s+/g, ' ').replace(/[\\`*_{}[\]<>#|~!]/g, '\\$&').replace(/@/g, '@\u200b');
const cod = (t: string) => { const x = t.replace(/\s+/g, ' ').replaceAll('`', 'ˋ'); return `\`${x}\``; };

export function enMarkdown(r: Resultado): string {
  const l = [`## Pacto: ${resumen(r)}`, '', md(sobreVersion(r)), ''];
  for (const n of NIVELES) {
    const cs = r.cambios.filter((c) => c.nivel === n);
    if (!cs.length) continue;
    l.push(n === 'compatible' ? `<details><summary>${TITULO[n]} (${cs.length})</summary>` : `### ${TITULO[n]} (${cs.length})`, '');
    for (const c of cs) {
      l.push(`- **${md(c.lugar)}**: ${md(c.mensaje)}${c.porque ? ` ${md(c.porque)}` : ''}`);
      if (c.operaciones.length) l.push(`  ${c.operaciones.slice(0, 8).map(cod).join(', ')}${c.operaciones.length > 8 ? ` y ${c.operaciones.length - 8} más` : ''}`);
    }
    l.push('');
    if (n === 'compatible') l.push('</details>', '');
  }
  return l.join('\n');
}

export function enTexto(r: Resultado, color = false): string {
  const pinta = (c: number, t: string) => (color ? `\u001b[${c}m${t}\u001b[0m` : t);
  // Sin caracteres de control: una especificación ajena no debe mover el cursor de tu terminal.
  const limpio = (t: string) => t.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  const C: Record<Nivel, number> = { rompe: 31, cuidado: 33, compatible: 32 };
  const l: string[] = [];
  for (const n of NIVELES)
    for (const c of r.cambios.filter((x) => x.nivel === n)) {
      l.push(`${pinta(C[n], TITULO[n].toUpperCase().padEnd(11))} ${pinta(1, limpio(c.lugar))}: ${limpio(c.mensaje)}`);
      if (c.porque) l.push(`            ${limpio(c.porque)}`);
      if (c.operaciones.length) l.push(pinta(2, `            ${limpio(c.operaciones.slice(0, 5).join(', '))}${c.operaciones.length > 5 ? ` y ${c.operaciones.length - 5} más` : ''}  [${c.regla}]`));
    }
  if (l.length) l.push('');
  l.push(pinta(1, `${resumen(r)}.`), limpio(sobreVersion(r)));
  return l.join('\n');
}
