import { parseDocument } from 'yaml';
import { campo, esObjeto, texto, type Json, type Objeto } from './tipos.ts';

export const LIMITE = 20 * 1024 * 1024;

export class ErrorDeLectura extends Error {}

/** Una especificación leída, con sus referencias internas listas para resolverse. */
export class Documento {
  raiz: Objeto;
  constructor(raiz: Objeto) {
    this.raiz = raiz;
  }

  get titulo(): string {
    return texto(campo(this.info, 'title')) ?? 'API sin título';
  }
  get version(): string {
    return texto(campo(this.info, 'version')) ?? '';
  }
  private get info(): Objeto {
    const i = campo(this.raiz, 'info');
    return esObjeto(i) ? i : {};
  }

  /** Sigue `$ref` hasta el objeto final. Devuelve también el nombre del último componente por el que pasó. */
  resolver(x: Json | undefined): { valor: Objeto; ref?: string; junto?: boolean } {
    let actual = x;
    let ref: string | undefined;
    for (let saltos = 0; esObjeto(actual); saltos++) {
      const r = texto(campo(actual, '$ref'));
      if (r === undefined) return { valor: actual, ref };
      if (saltos > 50) throw new ErrorDeLectura(`La referencia ${r} da vueltas sin llegar a nada.`);
      const destino = this.apuntar(r);
      ref = r;
      // OpenAPI 3.1 permite campos junto a $ref; se suman a lo que diga el componente.
      const { $ref: _, ...junto } = actual;
      const extras = Object.keys(junto).filter((k) => k !== 'description' && k !== 'summary');
      if (extras.length && esObjeto(destino) && !('$ref' in destino)) return { valor: { ...destino, ...junto }, ref, junto: true };
      actual = destino;
    }
    return { valor: {}, ref };
  }

  private apuntar(ref: string): Json {
    if (!ref.startsWith('#')) throw new ErrorDeLectura(`Pacto no sigue referencias a otros archivos: ${ref}. Une la especificación en un solo archivo antes de compararla.`);
    let x: Json = this.raiz;
    for (const parte of ref.slice(1).split('/').slice(1)) {
      let clave = parte;
      try { clave = decodeURIComponent(parte); } catch { /* un % suelto: se usa tal cual */ }
      clave = clave.replaceAll('~1', '/').replaceAll('~0', '~');
      const hijo: Json | undefined = Array.isArray(x) ? x[Number(clave)] : esObjeto(x) ? campo(x, clave) : undefined;
      if (hijo === undefined) throw new ErrorDeLectura(`La referencia ${ref} apunta a algo que no existe.`);
      x = hijo;
    }
    return x;
  }
}

/** Lee OpenAPI 3.0 o 3.1 en JSON o YAML. */
export function leer(contenido: string): Documento {
  if (contenido.length > LIMITE) throw new ErrorDeLectura('El archivo pasa de 20 MB.');
  if (!contenido.trim()) throw new ErrorDeLectura('Está vacío.');
  let raiz: Json;
  if (/^\s*\{/.test(contenido)) {
    try {
      raiz = JSON.parse(contenido) as Json;
    } catch (e) {
      throw new ErrorDeLectura(`No es JSON válido: ${(e as Error).message}`);
    }
  } else {
    const doc = parseDocument(contenido, { prettyErrors: true, logLevel: 'silent' });
    if (doc.errors.length) throw new ErrorDeLectura(`No es YAML válido: ${doc.errors[0].message.split('\n')[0]}`);
    try {
      raiz = JSON.parse(JSON.stringify(doc.toJS({ maxAliasCount: 100 }) ?? null)) as Json;
    } catch {
      throw new ErrorDeLectura('El YAML tiene alias que se repiten demasiado o en círculo.');
    }
  }
  if (!esObjeto(raiz)) throw new ErrorDeLectura('No parece una especificación de OpenAPI.');
  if ('swagger' in raiz) throw new ErrorDeLectura('Es Swagger 2.0. Conviértela a OpenAPI 3 para compararla.');
  const v = campo(raiz, 'openapi');
  if (!/^3\.[01]\b/.test(String(v ?? ''))) throw new ErrorDeLectura('Falta «openapi: 3.0.x» o «3.1.x» al inicio.');
  if (!esObjeto(campo(raiz, 'paths') ?? {})) throw new ErrorDeLectura('«paths» no es un objeto.');
  return new Documento(raiz);
}
