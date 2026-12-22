export type Nivel = 'rompe' | 'cuidado' | 'compatible';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Objeto = { [k: string]: Json };

export interface Cambio {
  /** Identificador estable de la regla, para ignorarla o buscarla. */
  regla: string;
  nivel: Nivel;
  mensaje: string;
  /** Qué le pasa a quien ya usa la API. Solo en lo que no es compatible. */
  porque?: string;
  /** Dónde está el cambio: «Pedido.total», «parámetro limite (query)». */
  lugar: string;
  /** Operaciones a las que afecta: «GET /pedidos». Vacío si es de toda la API. */
  operaciones: string[];
}

export const esObjeto = (x: unknown): x is Objeto => typeof x === 'object' && x !== null && !Array.isArray(x);
export const texto = (x: Json | undefined): string | undefined => (typeof x === 'string' ? x : undefined);
export const lista = (x: Json | undefined): Json[] => (Array.isArray(x) ? x : []);
export const objeto = (x: Json | undefined): Objeto => (esObjeto(x) ? x : {});
export const campo = (o: Objeto, k: string): Json | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);
export const iguales = (a: Json | undefined, b: Json | undefined): boolean => canonico(a) === canonico(b);

/** Texto igual para dos valores iguales, aunque las llaves vengan en otro orden. */
export function canonico(x: Json | undefined): string {
  if (Array.isArray(x)) return `[${x.map(canonico).join(',')}]`;
  if (esObjeto(x)) return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonico(x[k])}`).join(',')}}`;
  return JSON.stringify(x) ?? 'undefined';
}
