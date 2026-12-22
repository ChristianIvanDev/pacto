import { Comparador, type Reportar, type Sentido } from './esquemas.ts';
import type { Documento } from './lector.ts';
import { campo, canonico, esObjeto, iguales, lista, objeto, texto, type Cambio, type Nivel, type Objeto } from './tipos.ts';

const METODOS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const ORDEN: Record<Nivel, number> = { rompe: 0, cuidado: 1, compatible: 2 };

interface Operacion { nombre: string; ruta: string; op: Objeto; comun: Objeto }

/** `/pedidos/{id}` y `/pedidos/{pedidoId}` son la misma ruta para quien la llama. */
const forma = (ruta: string) => ruta.replace(/\{[^}]*\}/g, '{}');
const nombresDeRuta = (ruta: string) => [...ruta.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);

function operaciones(doc: Documento): Map<string, Operacion> {
  const r = new Map<string, Operacion>();
  for (const [ruta, x] of Object.entries(objeto(campo(doc.raiz, 'paths')))) {
    if (!ruta.startsWith('/')) continue;
    const comun = doc.resolver(x).valor;
    for (const m of METODOS) {
      const op = campo(comun, m);
      if (esObjeto(op)) r.set(`${m} ${forma(ruta)}`, { nombre: `${m.toUpperCase()} ${ruta}`, ruta, op, comun });
    }
  }
  return r;
}

export interface Resultado {
  cambios: Cambio[];
  cuenta: Record<Nivel, number>;
  version: { antes: string; despues: string; pide: 'mayor' | 'menor' | 'parche' | 'ninguna'; sube: 'mayor' | 'menor' | 'parche' | 'ninguna' | 'baja' | 'otra'; alcanza: boolean };
}

export function comparar(antes: Documento, despues: Documento): Resultado {
  const juntos = new Map<string, { cambio: Omit<Cambio, 'operaciones'>; operaciones: Set<string> }>();
  /** El mismo cambio en un componente que usan varias operaciones se cuenta una vez, con todas ellas. */
  const anotar = (operacion: string | null): Reportar => (c) => {
    const k = [c.regla, c.nivel, c.lugar, c.mensaje, c.porque].join('\u0000');
    let previo = juntos.get(k);
    if (!previo) juntos.set(k, (previo = { cambio: c, operaciones: new Set() }));
    if (operacion) previo.operaciones.add(operacion);
  };

  const lados: Lados = { pide: new Comparador(antes, despues, 'pide'), responde: new Comparador(antes, despues, 'responde') };
  const [oa, ob] = [operaciones(antes), operaciones(despues)];
  for (const [k, a] of oa) {
    const b = ob.get(k);
    if (!b) {
      const avisada = campo(a.op, 'deprecated') === true;
      anotar(a.nombre)({ regla: 'operacion-quitada', nivel: 'rompe', lugar: 'operación', mensaje: `La operación ya no existe${avisada ? ', aunque estaba marcada como obsoleta' : ''}.`, porque: 'Quien la llama recibirá un 404 o un 405.' });
    } else compararOperacion(antes, despues, lados, a, b, anotar(b.nombre));
  }
  for (const [k, b] of ob) if (!oa.has(k)) anotar(b.nombre)({ regla: 'operacion-nueva', nivel: 'compatible', lugar: 'operación', mensaje: 'Operación nueva.' });

  const servidores = (d: Documento) => lista(campo(d.raiz, 'servers')).map((s) => texto(campo(objeto(s), 'url')) ?? '');
  const quitados = servidores(antes).filter((u) => !servidores(despues).includes(u));
  if (quitados.length) anotar(null)({ regla: 'servidor-quitado', nivel: 'cuidado', lugar: 'servidores', mensaje: `Ya no aparece ${quitados.join(', ')}.`, porque: 'Quien tiene esa dirección guardada dejará de llegar si la apagas.' });

  const todos: Cambio[] = [...juntos.values()].map((x) => ({ ...x.cambio, operaciones: [...x.operaciones] }));
  // Un componente que se manda y se recibe puede ser compatible de ida y no de vuelta: basta con el aviso más grave.
  const mismo = (c: Cambio) => `${c.regla} ${c.lugar} ${c.mensaje}`;
  const graves = new Set(todos.filter((c) => c.nivel !== 'compatible').map(mismo));
  const cambios = todos.filter((c) => c.nivel !== 'compatible' || !graves.has(mismo(c))).sort((x, y) => ORDEN[x.nivel] - ORDEN[y.nivel]);
  const cuenta: Record<Nivel, number> = { rompe: 0, cuidado: 0, compatible: 0 };
  for (const c of cambios) cuenta[c.nivel]++;
  return { cambios, cuenta, version: version(antes.version, despues.version, cuenta, antes, despues) };
}

type Lados = Record<Sentido, Comparador>;

function compararOperacion(da: Documento, db: Documento, lados: Lados, a: Operacion, b: Operacion, reportar: Reportar) {
  const [idA, idB] = [texto(campo(a.op, 'operationId')), texto(campo(b.op, 'operationId'))];
  if (idA && idA !== idB) reportar({ regla: 'operation-id-distinto', nivel: 'cuidado', lugar: 'operationId', mensaje: idB ? `Cambió de ${idA} a ${idB}.` : `Ya no tiene (era ${idA}).`, porque: 'No afecta las llamadas, pero cambia el nombre de la función en los clientes que se crean a partir de la especificación.' });
  if (campo(a.op, 'deprecated') !== true && campo(b.op, 'deprecated') === true) reportar({ regla: 'operacion-obsoleta', nivel: 'compatible', lugar: 'operación', mensaje: 'Se marcó como obsoleta.' });
  parametros(da, db, lados, a, b, reportar);
  cuerpo(da, db, lados, a, b, reportar);
  respuestas(da, db, lados, a, b, reportar);
  seguridad(da, db, a, b, reportar);
}

function parametros(da: Documento, db: Documento, lados: Lados, a: Operacion, b: Operacion, reportar: Reportar) {
  const juntar = (doc: Documento, o: Operacion) => {
    const r = new Map<string, { nombre: string; en: string; p: Objeto }>();
    const orden = nombresDeRuta(o.ruta);
    for (const x of [...lista(campo(o.comun, 'parameters')), ...lista(campo(o.op, 'parameters'))]) {
      const p = doc.resolver(x).valor;
      const nombre = texto(campo(p, 'name')) ?? '', en = texto(campo(p, 'in')) ?? 'query';
      // Los de ruta se reconocen por su posición; los encabezados no distinguen mayúsculas.
      const k = en === 'path' ? `path ${orden.indexOf(nombre)}` : `${en} ${en === 'header' ? nombre.toLowerCase() : nombre}`;
      r.set(k, { nombre, en, p });
    }
    return r;
  };
  const [pa, pb] = [juntar(da, a), juntar(db, b)];
  const EN: Record<string, string> = { path: 'ruta', query: 'consulta', header: 'encabezado', cookie: 'cookie' };
  const contenido = (p: Objeto) => campo(p, 'schema') ?? campo(objeto(Object.values(objeto(campo(p, 'content')))[0]), 'schema');
  for (const [k, x] of pa) {
    const lugar = `parámetro ${x.nombre} (${EN[x.en] ?? x.en})`;
    const y = pb.get(k);
    if (!y) {
      reportar({ regla: 'parametro-quitado', nivel: 'cuidado', lugar, mensaje: 'El parámetro ya no existe.', porque: 'Quien lo manda no verá un error, pero la API lo ignorará: un filtro que deja de filtrar, por ejemplo.' });
      continue;
    }
    if (x.en === 'path' && x.nombre !== y.nombre) reportar({ regla: 'parametro-renombrado', nivel: 'compatible', lugar, mensaje: `Ahora se llama ${y.nombre}. La dirección es la misma.` });
    const [ra, rb] = [campo(x.p, 'required') === true, campo(y.p, 'required') === true];
    if (x.en !== 'path' && ra !== rb) reportar({ regla: rb ? 'parametro-ahora-obligatorio' : 'parametro-ya-no-obligatorio', nivel: rb ? 'rompe' : 'compatible', lugar, mensaje: rb ? 'Ahora es obligatorio.' : 'Ya no es obligatorio.', porque: rb ? 'Quien no lo manda recibirá un error.' : undefined });
    const estilo = (o: { en: string; p: Objeto }) => { const s = texto(campo(o.p, 'style')) ?? (o.en === 'query' || o.en === 'cookie' ? 'form' : 'simple'); return `${s}, explode ${campo(o.p, 'explode') ?? s === 'form'}`; };
    if (estilo(x) !== estilo(y)) reportar({ regla: 'parametro-otro-estilo', nivel: 'rompe', lugar, mensaje: `Cambió cómo se escribe en la petición: de «${estilo(x)}» a «${estilo(y)}».`, porque: 'Las listas y objetos que mandan los clientes se leerán mal.' });
    lados.pide.desde(contenido(x.p) ?? {}, contenido(y.p) ?? {}, lugar, reportar);
  }
  for (const [k, y] of pb) {
    if (pa.has(k)) continue;
    const obligatorio = campo(y.p, 'required') === true;
    reportar({ regla: obligatorio ? 'parametro-obligatorio-nuevo' : 'parametro-nuevo', nivel: obligatorio ? 'rompe' : 'compatible', lugar: `parámetro ${y.nombre} (${EN[y.en] ?? y.en})`, mensaje: obligatorio ? 'Parámetro nuevo y obligatorio.' : 'Parámetro nuevo y opcional.', porque: obligatorio ? 'Ningún cliente de hoy lo manda: todos recibirán un error.' : undefined });
  }
}

/** Compara lo que hay en cada tipo de contenido (`application/json`…). */
function contenidos(lados: Lados, sentido: Sentido, a: Objeto, b: Objeto, lugar: string, reportar: Reportar) {
  const mapa = (o: Objeto) => new Map(Object.entries(objeto(campo(o, 'content'))).map(([k, v]) => [k.toLowerCase().replace(/\s/g, ''), objeto(v)]));
  const [ca, cb] = [mapa(a), mapa(b)];
  for (const [tipo, x] of ca) {
    const y = cb.get(tipo);
    if (!y) reportar({ regla: 'contenido-quitado', nivel: 'rompe', lugar, mensaje: `Ya no ${sentido === 'pide' ? 'acepta' : 'devuelve'} ${tipo}.`, porque: sentido === 'pide' ? 'Quien manda ese formato recibirá un 415.' : 'Quien lee ese formato va a fallar.' });
    else lados[sentido].desde(campo(x, 'schema') ?? {}, campo(y, 'schema') ?? {}, lugar, reportar);
  }
  for (const tipo of cb.keys()) if (!ca.has(tipo)) reportar({ regla: 'contenido-nuevo', nivel: 'compatible', lugar, mensaje: `Ahora también ${sentido === 'pide' ? 'acepta' : 'puede devolver'} ${tipo}.` });
}

function cuerpo(da: Documento, db: Documento, lados: Lados, a: Operacion, b: Operacion, reportar: Reportar) {
  const [xa, xb] = [campo(a.op, 'requestBody'), campo(b.op, 'requestBody')];
  if (xa === undefined && xb === undefined) return;
  const lugar = 'cuerpo de la petición';
  const [ca, cb] = [da.resolver(xa).valor, db.resolver(xb).valor];
  if (xb === undefined) return reportar({ regla: 'cuerpo-quitado', nivel: 'cuidado', lugar, mensaje: 'La operación ya no recibe un cuerpo.', porque: 'Lo que manden los clientes se ignorará.' });
  const [ra, rb] = [campo(ca, 'required') === true, campo(cb, 'required') === true];
  if (xa === undefined) return reportar({ regla: 'cuerpo-nuevo', nivel: rb ? 'rompe' : 'compatible', lugar, mensaje: rb ? 'Ahora pide un cuerpo obligatorio.' : 'Ahora acepta un cuerpo opcional.', porque: rb ? 'Ningún cliente de hoy lo manda.' : undefined });
  if (ra !== rb) reportar({ regla: rb ? 'cuerpo-ahora-obligatorio' : 'cuerpo-ya-no-obligatorio', nivel: rb ? 'rompe' : 'compatible', lugar, mensaje: rb ? 'Ahora es obligatorio.' : 'Ya no es obligatorio.', porque: rb ? 'Quien no lo manda recibirá un error.' : undefined });
  contenidos(lados, 'pide', ca, cb, lugar, reportar);
}

function respuestas(da: Documento, db: Documento, lados: Lados, a: Operacion, b: Operacion, reportar: Reportar) {
  const [ra, rb] = [objeto(campo(a.op, 'responses')), objeto(campo(b.op, 'responses'))];
  for (const [codigo, x] of Object.entries(ra)) {
    const lugar = `respuesta ${codigo}`;
    const y = campo(rb, codigo);
    if (y === undefined) {
      const exito = /^2/.test(codigo);
      reportar({ regla: 'respuesta-quitada', nivel: exito ? 'rompe' : 'cuidado', lugar, mensaje: `Ya no se documenta la respuesta ${codigo}.`, porque: exito ? 'Quien espera ese código de éxito va a tratar la respuesta como error.' : 'Quien maneja ese error en particular puede recibir otro.' });
      continue;
    }
    const [va, vb] = [da.resolver(x).valor, db.resolver(y).valor];
    contenidos(lados, 'responde', va, vb, lugar, reportar);
    const encabezados = (o: Objeto) => new Set(Object.keys(objeto(campo(o, 'headers'))).map((h) => h.toLowerCase()));
    const hb = encabezados(vb);
    for (const h of encabezados(va)) if (!hb.has(h)) reportar({ regla: 'encabezado-quitado', nivel: 'cuidado', lugar, mensaje: `Ya no se devuelve el encabezado ${h}.`, porque: 'Quien lo lee dejará de recibirlo.' });
  }
  for (const codigo of Object.keys(rb)) if (campo(ra, codigo) === undefined) reportar({ regla: 'respuesta-nueva', nivel: 'compatible', lugar: `respuesta ${codigo}`, mensaje: `Se documentó la respuesta ${codigo}.` });
}

function seguridad(da: Documento, db: Documento, a: Operacion, b: Operacion, reportar: Reportar) {
  // Cada elemento es una forma de entrar; dentro de cada uno, todo se pide a la vez.
  const formas = (doc: Documento, o: Operacion) => {
    const s = campo(o.op, 'security') ?? campo(doc.raiz, 'security');
    const r = lista(s).map((x) => new Map(Object.entries(objeto(x)).map(([k, v]) => [k, lista(v).map(String)])));
    return r.length ? r : [new Map<string, string[]>()];
  };
  const [fa, fb] = [formas(da, a), formas(db, b)];
  const di = (f: Map<string, string[]>) => (f.size ? [...f].map(([k, v]) => (v.length ? `${k} (${v.join(', ')})` : k)).join(' y ') : 'sin autenticación');
  const basta = (tengo: Map<string, string[]>, pide: Map<string, string[]>) => [...pide].every(([k, v]) => tengo.has(k) && v.every((x) => tengo.get(k)!.includes(x)));
  const lugar = 'autenticación';
  const perdidas = fa.filter((x) => !fb.some((y) => basta(x, y)));
  for (const x of perdidas) reportar({ regla: 'autenticacion-mas-estricta', nivel: 'rompe', lugar, mensaje: `Ya no basta con: ${di(x)}. Ahora pide: ${fb.map(di).join(', o bien ')}.`, porque: 'Quien entra de esa forma recibirá un 401 o un 403.' });
  if (!perdidas.length && canonico(fa.map(di).sort()) !== canonico(fb.map(di).sort())) reportar({ regla: 'autenticacion-mas-abierta', nivel: 'compatible', lugar, mensaje: `Ahora pide: ${fb.map(di).join(', o bien ')}.` });
  const esquemas = (doc: Documento, k: string) => campo(objeto(campo(objeto(campo(doc.raiz, 'components')), 'securitySchemes')), k);
  for (const k of new Set(fa.flatMap((x) => [...x.keys()]))) {
    const [x, y] = [esquemas(da, k), esquemas(db, k)];
    if (!x || !y) continue;
    const esencial = (v: Objeto) => { return { type: campo(v, 'type') ?? null, scheme: campo(v, 'scheme') ?? null, in: campo(v, 'in') ?? null, name: campo(v, 'name') ?? null }; };
    if (!iguales(esencial(da.resolver(x).valor), esencial(db.resolver(y).valor))) reportar({ regla: 'autenticacion-distinta', nivel: 'rompe', lugar, mensaje: `Cambió cómo se manda ${k}.`, porque: 'Las credenciales de los clientes de hoy llegarán donde la API ya no las busca.' });
  }
}

function version(antes: string, despues: string, cuenta: Record<Nivel, number>, a: Documento, b: Documento): Resultado['version'] {
  const pide = cuenta.rompe ? 'mayor' : cuenta.cuidado || cuenta.compatible ? 'menor' : iguales(a.raiz, b.raiz) ? 'ninguna' : 'parche';
  const partes = (v: string) => /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v)?.slice(1).map((x) => Number(x ?? 0));
  const [x, y] = [partes(antes), partes(despues)];
  let sube: Resultado['version']['sube'] = 'otra';
  if (x && y) {
    const i = [0, 1, 2].findIndex((n) => x[n] !== y[n]);
    sube = i < 0 ? 'ninguna' : y[i] < x[i] ? 'baja' : (['mayor', 'menor', 'parche'] as const)[i];
  }
  const FUERZA = { mayor: 3, menor: 2, parche: 1, ninguna: 0, baja: -1, otra: 3 };
  // Antes de la 1.0, semver permite romper en una versión menor.
  const alcanza = FUERZA[sube] >= FUERZA[pide] || (pide === 'mayor' && x?.[0] === 0 && sube === 'menor');
  return { antes, despues, pide, sube, alcanza };
}
