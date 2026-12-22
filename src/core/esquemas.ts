import { ErrorDeLectura, type Documento } from './lector.ts';
import { campo, canonico, esObjeto, iguales, lista, objeto, texto, type Json, type Nivel, type Objeto } from './tipos.ts';

/**
 * De qué lado viaja el dato. Es lo que decide si un cambio rompe:
 * - `pide`: lo manda el cliente. La versión nueva debe aceptar todo lo que aceptaba la anterior.
 * - `responde`: lo manda la API. La versión nueva no debe mandar nada que el cliente no esperara.
 */
export type Sentido = 'pide' | 'responde';

export type Reportar = (c: { regla: string; nivel: Nivel; mensaje: string; porque?: string; lugar: string }) => void;

interface Vista { valor: Objeto; ref?: string; junto?: boolean }

const TIPOS = ['array', 'boolean', 'integer', 'null', 'number', 'object', 'string'];
const NOMBRE_TIPO: Record<string, string> = { array: 'lista', boolean: 'booleano', integer: 'entero', null: 'nulo', number: 'número', object: 'objeto', string: 'texto' };
const nombreRef = (ref: string) => decodeURIComponent(ref.split('/').pop() ?? ref);
const corto = (x: Json | undefined) => { const t = canonico(x); return t.length > 60 ? `${t.slice(0, 57)}…` : t; };
const enlistar = (xs: string[]) => (xs.length > 6 ? `${xs.slice(0, 6).join(', ')} y ${xs.length - 6} más` : xs.join(', '));

/** Tipos que acepta un esquema; `null` si acepta cualquiera. */
function tipos(s: Objeto): Set<string> | null {
  const t = campo(s, 'type');
  let r = typeof t === 'string' ? [t] : lista(t).filter((x): x is string => typeof x === 'string');
  if (!r.length) {
    // Sin «type», pero con señas claras de qué es
    if (esObjeto(campo(s, 'properties'))) r = ['object'];
    else if (campo(s, 'items') !== undefined) r = ['array'];
    else {
      const valores = permitidos(s);
      if (!valores?.length) return null;
      r = [...new Set(valores.map((v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v)))];
    }
  }
  if (campo(s, 'nullable') === true) r.push('null');
  return new Set(r.filter((x) => TIPOS.includes(x)));
}

const acepta = (t: Set<string>, uno: string) => t.has(uno) || (uno === 'integer' && t.has('number'));

/** Los valores permitidos; `const` es un enum de uno. */
function permitidos(s: Objeto): Json[] | null {
  if (campo(s, 'const') !== undefined) return [campo(s, 'const')!];
  const e = campo(s, 'enum');
  return Array.isArray(e) ? e : null;
}

const esNulo = (x: Json) => esObjeto(x) && campo(x, 'type') === 'null';

/**
 * Deja el esquema en una sola pieza:
 * - suma los `allOf` (las propiedades y los obligatorios se acumulan);
 * - lee `anyOf: [X, null]`, como lo escriben FastAPI y otros en 3.1, igual que «X, que puede ser nulo».
 */
function aplanar(doc: Documento, v: Vista, hondo = 0): Vista {
  if (hondo > 20) return v;
  for (const k of ['anyOf', 'oneOf']) {
    const variantes = lista(campo(v.valor, k));
    const resto = variantes.filter((x) => !esNulo(x));
    if (resto.length !== 1 || variantes.length < 2) continue;
    const { [k]: _, ...propio } = v.valor;
    const unica = aplanar(doc, doc.resolver(resto[0]), hondo + 1).valor;
    return aplanar(doc, { valor: { ...unica, ...propio, nullable: true }, ref: v.ref }, hondo + 1);
  }
  const partes = lista(campo(v.valor, 'allOf'));
  if (!partes.length) return v;
  const { allOf: _, ...propio } = v.valor;
  const r: Objeto = {};
  const propiedades: Objeto = {};
  const requeridos = new Set<Json>();
  for (const parte of [...partes.map((p) => aplanar(doc, doc.resolver(p), hondo + 1).valor), propio as Objeto]) {
    Object.assign(r, parte);
    Object.assign(propiedades, objeto(campo(parte, 'properties')));
    for (const x of lista(campo(parte, 'required'))) requeridos.add(x);
  }
  if (Object.keys(propiedades).length) r.properties = propiedades;
  if (requeridos.size) r.required = [...requeridos];
  return { valor: r, ref: v.ref };
}

/** Límite inferior o superior efectivo, con «exclusive» como booleano (3.0) o número (3.1). */
function limite(s: Objeto, lado: 'minimum' | 'maximum'): { n: number; abierto: boolean } | null {
  const n = campo(s, lado);
  const ex = campo(s, lado === 'minimum' ? 'exclusiveMinimum' : 'exclusiveMaximum');
  if (typeof ex === 'number' && (typeof n !== 'number' || (lado === 'minimum' ? ex >= n : ex <= n))) return { n: ex, abierto: true };
  return typeof n === 'number' ? { n, abierto: ex === true } : null;
}

const RANGOS: [min: string, max: string, que: string][] = [
  ['minLength', 'maxLength', 'el largo'],
  ['minItems', 'maxItems', 'la cantidad de elementos'],
  ['minProperties', 'maxProperties', 'la cantidad de propiedades'],
];

type Hallazgo = Parameters<Reportar>[0];
/** Lo que cambió en un par de componentes, sin contar lo de los componentes que usa por dentro. */
interface Nodo { cambios: Hallazgo[]; usa: Set<string> }

/**
 * Compara esquemas de un lado de la API. Se usa el mismo para todas las operaciones: cada componente se
 * compara una sola vez y después solo se recorre quién usa a quién. Así también terminan los que se
 * contienen a sí mismos.
 */
export class Comparador {
  private antes: Documento;
  private despues: Documento;
  private sentido: Sentido;
  private nodos = new Map<string, Nodo>();
  private pendientes: (() => void)[] = [];
  private actual: Nodo = { cambios: [], usa: new Set() };

  constructor(antes: Documento, despues: Documento, sentido: Sentido) {
    this.antes = antes;
    this.despues = despues;
    this.sentido = sentido;
  }

  /** Compara desde una operación y reporta lo suyo y lo de todos los componentes a los que llega. */
  desde(a: Json | undefined, b: Json | undefined, lugar: string, reportar: Reportar): void {
    const raiz: Nodo = { cambios: [], usa: new Set() };
    this.actual = raiz;
    this.comparar(a, b, lugar);
    for (let sigue = this.pendientes.pop(); sigue; sigue = this.pendientes.pop()) sigue();
    raiz.cambios.forEach(reportar);
    const vistos = new Set(raiz.usa);
    for (const k of vistos) { // un Set se recorre también en lo que se le agrega durante el recorrido
      const n = this.nodos.get(k)!;
      n.cambios.forEach(reportar);
      n.usa.forEach((x) => vistos.add(x));
    }
  }

  private reportar(c: Hallazgo) { this.actual.cambios.push(c); }

  private comparar(a: Json | undefined, b: Json | undefined, lugar: string): void {
    if (a === undefined && b === undefined) return;
    if (typeof a === 'boolean' || typeof b === 'boolean') {
      // En 3.1 un esquema puede ser true (todo) o false (nada)
      if (!iguales(a, b)) this.reportar({ regla: 'esquema-distinto', nivel: 'cuidado', lugar, mensaje: 'El esquema cambió por completo.', porque: 'Revísalo a mano.' });
      return;
    }
    const va = this.antes.resolver(a), vb = this.despues.resolver(b);
    const revisar = (donde: string) => this.esquema(aplanar(this.antes, va).valor, aplanar(this.despues, vb).valor, donde);
    // Lo escrito junto a un $ref (3.1) es propio de este lugar: no vale para los demás que usan el componente.
    if (!va.ref || !vb.ref || va.junto || vb.junto) {
      if (this.hondo > 200) throw new ErrorDeLectura('Los esquemas están anidados a demasiada profundidad.');
      this.hondo++;
      revisar(lugar);
      this.hondo--;
      return;
    }
    const k = `${va.ref} ${vb.ref}`;
    this.actual.usa.add(k);
    if (this.nodos.has(k)) return;
    const nodo: Nodo = { cambios: [], usa: new Set() };
    this.nodos.set(k, nodo);
    // El cambio se nombra por el componente donde está («Cliente.correo»), no por cada camino que llega a él.
    this.pendientes.push(() => { this.actual = nodo; revisar(nombreRef(vb.ref!)); });
  }
  private hondo = 0;

  private get pide() { return this.sentido === 'pide'; }

  /** Un cambio que recorta (lo nuevo es más estrecho) o amplía lo permitido. */
  private ajuste(recorta: boolean, regla: string, lugar: string, mensaje: string, porque: { pide: string; responde: string }) {
    if (this.pide && recorta) this.reportar({ regla, nivel: 'rompe', lugar, mensaje, porque: porque.pide });
    else if (!this.pide && !recorta) this.reportar({ regla, nivel: 'cuidado', lugar, mensaje, porque: porque.responde });
    else this.reportar({ regla, nivel: 'compatible', lugar, mensaje });
  }

  private esquema(a: Objeto, b: Objeto, lugar: string): void {
    if (iguales(a, b) && !tieneRefs(a)) return;
    const [ta, tb] = [tipos(a), tipos(b)];
    if (!this.tipo(ta, tb, lugar)) return; // si ya no es lo mismo, comparar lo de adentro solo hace ruido
    this.valores(a, b, lugar);
    this.formato(a, b, lugar);
    this.limites(a, b, lugar);
    this.propiedades(a, b, lugar);
    if (campo(a, 'items') !== undefined && campo(b, 'items') !== undefined) this.comparar(campo(a, 'items'), campo(b, 'items'), `${lugar}[]`);
    this.variantes(a, b, lugar);
    const sinRevisar = ['not', 'if', 'then', 'else', 'patternProperties', 'prefixItems', 'contains', 'propertyNames', 'dependentRequired', 'dependentSchemas', 'unevaluatedProperties'].filter((k) => !iguales(campo(a, k), campo(b, k)));
    if (sinRevisar.length) this.reportar({ regla: 'sin-revisar', nivel: 'cuidado', lugar, mensaje: `Cambió ${enlistar(sinRevisar.map((k) => `«${k}»`))}.`, porque: 'Pacto no sabe si esto es compatible: revísalo a mano.' });
  }

  private tipo(ta: Set<string> | null, tb: Set<string> | null, lugar: string): boolean {
    const nombre = (t: Set<string> | null) => (t ? [...t].map((x) => NOMBRE_TIPO[x]).join(' o ') : 'cualquier tipo');
    if (!ta && !tb) return true;
    const dejo = tb === null ? [] : [...(ta ?? TIPOS)].filter((t) => !acepta(tb, t));
    const llego = ta === null ? [] : [...(tb ?? TIPOS)].filter((t) => !acepta(ta, t));
    if (!dejo.length && !llego.length) return true;
    const soloNulo = (xs: string[]) => xs.length === 1 && xs[0] === 'null';
    if (soloNulo([...dejo, ...llego])) {
      const puede = llego.length === 1;
      const mensaje = puede ? 'Ahora puede ser nulo.' : 'Ya no puede ser nulo.';
      const rompe = this.pide ? !puede : puede;
      this.reportar({ regla: puede ? 'ahora-nulo' : 'ya-no-nulo', nivel: rompe ? 'rompe' : 'compatible', lugar, mensaje, porque: rompe ? (this.pide ? 'Quien manda nulo recibirá un error.' : 'Quien lo lee sin revisar si es nulo puede fallar.') : undefined });
      return true;
    }
    const malos = this.pide ? dejo : llego;
    const mensaje = `Cambió de ${nombre(ta)} a ${nombre(tb)}.`;
    if (malos.length) this.reportar({ regla: 'tipo-distinto', nivel: 'rompe', lugar, mensaje, porque: this.pide ? `Quien manda ${malos.map((x) => NOMBRE_TIPO[x]).join(' o ')} recibirá un error.` : `Quien espera ${nombre(ta)} puede recibir ${malos.map((x) => NOMBRE_TIPO[x]).join(' o ')}.` });
    else this.reportar({ regla: 'tipo-distinto', nivel: 'compatible', lugar, mensaje });
    return [...(ta ?? TIPOS)].some((t) => t !== 'null' && (tb === null || acepta(tb, t)));
  }

  private valores(a: Objeto, b: Objeto, lugar: string) {
    const [ea, eb] = [permitidos(a), permitidos(b)];
    if (!ea && !eb) return;
    const porque = { pide: 'Quien manda alguno de esos valores recibirá un error.', responde: 'Un cliente que solo contempla los valores de antes puede fallar con uno nuevo.' };
    if (!ea) return this.ajuste(true, 'valores-limitados', lugar, `Ahora solo acepta: ${enlistar(eb!.map(corto))}.`, { ...porque, pide: 'Quien manda cualquier otro valor recibirá un error.' });
    if (!eb) return this.ajuste(false, 'valores-abiertos', lugar, 'Ya no tiene una lista cerrada de valores.', porque);
    const [ca, cb] = [new Set(ea.map(canonico)), new Set(eb.map(canonico))];
    const fuera = ea.filter((x) => !cb.has(canonico(x))), nuevos = eb.filter((x) => !ca.has(canonico(x)));
    if (fuera.length) this.ajuste(true, 'valor-quitado', lugar, `Ya no está ${fuera.length > 1 ? 'entre los valores' : 'el valor'} ${enlistar(fuera.map(corto))}.`, porque);
    if (nuevos.length) this.ajuste(false, 'valor-nuevo', lugar, `Se ${nuevos.length > 1 ? 'agregaron los valores' : 'agregó el valor'} ${enlistar(nuevos.map(corto))}.`, porque);
  }

  private formato(a: Objeto, b: Objeto, lugar: string) {
    const [fa, fb] = [texto(campo(a, 'format')), texto(campo(b, 'format'))];
    if (fa !== fb) {
      const mensaje = fa && fb ? `El formato cambió de ${fa} a ${fb}.` : fb ? `Ahora tiene formato ${fb}.` : `Ya no tiene formato ${fa}.`;
      const crece = (fa === 'int32' && fb === 'int64') || (fa === 'float' && fb === 'double');
      if (crece) this.ajuste(false, 'formato-distinto', lugar, mensaje, { pide: '', responde: 'El valor puede ya no caber en la variable del cliente.' });
      else if (this.pide ? !fb : !fa) this.reportar({ regla: 'formato-distinto', nivel: 'compatible', lugar, mensaje });
      else this.reportar({ regla: 'formato-distinto', nivel: 'cuidado', lugar, mensaje, porque: this.pide ? 'Los valores de antes pueden ya no ser válidos, si la API revisa el formato.' : 'Quien lo interpreta con el formato de antes puede fallar.' });
    }
    const [pa, pb] = [texto(campo(a, 'pattern')), texto(campo(b, 'pattern'))];
    if (pa === pb) return;
    if (!pa) this.ajuste(true, 'patron-distinto', lugar, `Ahora debe cumplir el patrón ${pb}.`, { pide: 'Los valores que no lo cumplan recibirán un error.', responde: '' });
    else if (!pb) this.ajuste(false, 'patron-distinto', lugar, 'Ya no tiene que cumplir un patrón.', { pide: '', responde: 'Pueden llegar valores con otra forma.' });
    else this.reportar({ regla: 'patron-distinto', nivel: 'cuidado', lugar, mensaje: `El patrón cambió de ${pa} a ${pb}.`, porque: 'No se puede saber si acepta lo mismo: revísalo a mano.' });
  }

  private limites(a: Objeto, b: Objeto, lugar: string) {
    const porque = { pide: 'Valores que antes eran válidos recibirán un error.', responde: 'Pueden llegar valores fuera de lo que el cliente esperaba.' };
    for (const lado of ['minimum', 'maximum'] as const) {
      const [la, lb] = [limite(a, lado), limite(b, lado)];
      if (la?.n === lb?.n && la?.abierto === lb?.abierto) continue;
      const que = lado === 'minimum' ? 'mínimo' : 'máximo';
      const di = (l: { n: number; abierto: boolean }) => `${l.n}${l.abierto ? ' (sin incluirlo)' : ''}`;
      const recorta = !la || (!!lb && (la.n === lb.n ? lb.abierto : lado === 'minimum' ? lb.n > la.n : lb.n < la.n));
      this.ajuste(recorta, 'limite-distinto', lugar, !la ? `Ahora tiene un ${que} de ${di(lb!)}.` : !lb ? `Ya no tiene un ${que} (era ${di(la)}).` : `El ${que} cambió de ${di(la)} a ${di(lb)}.`, porque);
    }
    for (const [min, max, que] of RANGOS)
      for (const k of [min, max]) {
        const num = (x: Json | undefined) => (typeof x === 'number' ? x : k === min ? 0 : Infinity);
        const [na, nb] = [num(campo(a, k)), num(campo(b, k))];
        if (na === nb) continue;
        const di = (n: number) => (n === Infinity ? 'sin límite' : String(n));
        this.ajuste(k === min ? nb > na : nb < na, 'limite-distinto', lugar, `El ${k === min ? 'mínimo' : 'máximo'} para ${que} pasó de ${di(na)} a ${di(nb)}.`, porque);
      }
    const [ma, mb] = [campo(a, 'multipleOf'), campo(b, 'multipleOf')];
    if (ma !== mb) {
      const recorta = typeof mb === 'number' && !(typeof ma === 'number' && Number.isInteger(ma / mb));
      this.ajuste(recorta, 'limite-distinto', lugar, mb === undefined ? `Ya no tiene que ser múltiplo de ${ma}.` : `Ahora debe ser múltiplo de ${mb}.`, porque);
    }
    if (campo(a, 'uniqueItems') !== campo(b, 'uniqueItems') && (campo(a, 'uniqueItems') || campo(b, 'uniqueItems')))
      this.ajuste(campo(b, 'uniqueItems') === true, 'limite-distinto', lugar, campo(b, 'uniqueItems') ? 'Ya no acepta elementos repetidos.' : 'Ahora puede tener elementos repetidos.', porque);
  }

  private propiedades(a: Objeto, b: Objeto, lugar: string) {
    const oculta = this.pide ? 'readOnly' : 'writeOnly';
    const visibles = (doc: Documento, s: Objeto) => new Map(Object.entries(objeto(campo(s, 'properties'))).filter(([, p]) => !esObjeto(p) || campo(doc.resolver(p).valor, oculta) !== true));
    const [pa, pb] = [visibles(this.antes, a), visibles(this.despues, b)];
    const [ra, rb] = [new Set(lista(campo(a, 'required'))), new Set(lista(campo(b, 'required')))];
    const cerradoAntes = campo(a, 'additionalProperties') === false, cerradoDespues = campo(b, 'additionalProperties') === false;

    for (const [k, p] of pa) {
      const aqui = `${lugar}.${k}`;
      if (!pb.has(k)) {
        if (this.pide) this.reportar({ regla: 'propiedad-quitada', nivel: cerradoDespues ? 'rompe' : 'cuidado', lugar: aqui, mensaje: 'La propiedad ya no existe.', porque: cerradoDespues ? 'El esquema no acepta propiedades de más: quien la manda recibirá un error.' : 'Quien la manda no verá un error, pero la API la ignorará.' });
        else this.reportar({ regla: 'propiedad-quitada', nivel: ra.has(k) ? 'rompe' : 'cuidado', lugar: aqui, mensaje: 'La propiedad ya no se devuelve.', porque: ra.has(k) ? 'Siempre venía en la respuesta: quien la lee va a fallar.' : 'Era opcional, pero quien la usa deja de recibirla.' });
        continue;
      }
      if (ra.has(k) !== rb.has(k)) {
        const ahora = rb.has(k);
        const rompe = this.pide ? ahora : !ahora;
        this.reportar({
          regla: ahora ? 'ahora-obligatoria' : 'ya-no-obligatoria', nivel: rompe ? 'rompe' : 'compatible', lugar: aqui,
          mensaje: this.pide ? (ahora ? 'Ahora es obligatoria.' : 'Ya no es obligatoria.') : ahora ? 'Ahora viene siempre.' : 'Ahora puede no venir.',
          porque: rompe ? (this.pide ? 'Quien no la manda recibirá un error.' : 'Antes venía siempre: quien la lee sin revisar puede fallar.') : undefined,
        });
      }
      this.comparar(p, pb.get(k), aqui);
    }
    for (const k of pb.keys()) {
      if (pa.has(k)) continue;
      const aqui = `${lugar}.${k}`;
      if (this.pide && rb.has(k)) this.reportar({ regla: 'propiedad-obligatoria-nueva', nivel: 'rompe', lugar: aqui, mensaje: 'Propiedad nueva y obligatoria.', porque: 'Ningún cliente de hoy la manda: todos recibirán un error.' });
      else if (!this.pide && cerradoAntes) this.reportar({ regla: 'propiedad-nueva', nivel: 'cuidado', lugar: aqui, mensaje: 'Propiedad nueva.', porque: 'El esquema decía que no habría propiedades de más: un cliente que lo revise puede rechazarla.' });
      else this.reportar({ regla: 'propiedad-nueva', nivel: 'compatible', lugar: aqui, mensaje: this.pide ? 'Propiedad nueva y opcional.' : 'Propiedad nueva.' });
    }
    const [xa, xb] = [campo(a, 'additionalProperties'), campo(b, 'additionalProperties')];
    if (cerradoAntes !== cerradoDespues) this.ajuste(cerradoDespues, 'propiedades-de-mas', lugar, cerradoDespues ? 'Ya no acepta propiedades que no estén en la lista.' : 'Ahora acepta propiedades que no estén en la lista.', { pide: 'Quien manda propiedades de más recibirá un error.', responde: 'Pueden llegar propiedades que el cliente no espera.' });
    else if (esObjeto(xa) && esObjeto(xb)) this.comparar(xa, xb, `${lugar}.*`);
    else if (esObjeto(xb) && !esObjeto(xa)) this.ajuste(true, 'propiedades-de-mas', lugar, 'Ahora las propiedades de más deben cumplir un esquema.', { pide: 'Quien manda otra cosa recibirá un error.', responde: '' });
  }

  private variantes(a: Objeto, b: Objeto, lugar: string) {
    for (const k of ['oneOf', 'anyOf']) {
      const [la, lb] = [lista(campo(a, k)), lista(campo(b, k))];
      if (!la.length && !lb.length) continue;
      if (!la.length || !lb.length) {
        this.reportar({ regla: 'variantes-distintas', nivel: 'cuidado', lugar, mensaje: lb.length ? `Ahora puede ser una de ${lb.length} variantes.` : 'Ya no tiene variantes.', porque: 'Pacto no compara un esquema simple con uno de variantes: revísalo a mano.' });
        continue;
      }
      // Se emparejan por nombre de componente o título; las que no tienen, por ser idénticas o por posición.
      const clave = (doc: Documento, x: Json) => { const r = doc.resolver(x); return r.ref ?? texto(campo(r.valor, 'title')); };
      const quedan = lb.map((x, i) => ({ x, i, c: clave(this.despues, x) }));
      const sueltas: { x: Json; i: number }[] = [];
      const sacar = (f: (q: (typeof quedan)[number]) => boolean) => { const n = quedan.findIndex(f); return n < 0 ? undefined : quedan.splice(n, 1)[0]; };
      const nombre = (doc: Documento, x: Json, i: number) => { const c = clave(doc, x); return c ? nombreRef(c) : esNulo(x) ? 'nulo' : `variante ${i + 1}`; };
      la.forEach((x, i) => {
        const c = clave(this.antes, x);
        const par = c ? sacar((q) => q.c === c) : sacar((q) => !q.c && iguales(q.x, x));
        if (par) this.comparar(x, par.x, `${lugar} (${nombre(this.antes, x, i)})`);
        else sueltas.push({ x, i });
      });
      for (const { x, i } of sueltas) {
        const par = clave(this.antes, x) ? undefined : sacar((q) => !q.c && q.i === i);
        if (par) this.comparar(x, par.x, `${lugar} (variante ${i + 1})`);
        else this.ajuste(true, 'variante-quitada', lugar, `Ya no puede ser ${nombre(this.antes, x, i)}.`, { pide: 'Quien manda esa variante recibirá un error.', responde: '' });
      }
      for (const q of quedan) this.ajuste(false, 'variante-nueva', lugar, `Ahora también puede ser ${nombre(this.despues, q.x, q.i)}.`, { pide: '', responde: 'Un cliente que no conoce esa variante puede fallar al recibirla.' });
    }
  }
}

/** Dos esquemas con el mismo texto pueden ser distintos si apuntan a componentes que cambiaron. */
function tieneRefs(x: Json): boolean {
  if (Array.isArray(x)) return x.some(tieneRefs);
  return esObjeto(x) && (typeof campo(x, '$ref') === 'string' || Object.values(x).some(tieneRefs));
}
