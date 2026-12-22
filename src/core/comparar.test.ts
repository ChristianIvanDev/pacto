import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { comparar } from './comparar.ts';
import { enMarkdown, enTexto, filtrar, resumen, sobreVersion } from './informe.ts';
import { Documento, ErrorDeLectura, leer } from './lector.ts';
import type { Objeto } from './tipos.ts';

type Partes = { schemas?: Objeto; version?: string } & Objeto;
const doc = (paths: Objeto, { schemas = {}, version = '1.0.0', ...mas }: Partes = {}) =>
  new Documento({ openapi: '3.1.0', info: { title: 'x', version }, paths, components: { schemas }, ...mas } as Objeto);
const json = (schema: unknown) => ({ content: { 'application/json': { schema } } }) as unknown as Objeto;
const pide = (s: unknown, schemas: Objeto = {}) => doc({ '/a': { post: { requestBody: { required: true, ...json(s) }, responses: { 200: { description: '' } } } } }, { schemas });
const responde = (s: unknown, schemas: Objeto = {}) => doc({ '/a': { get: { responses: { 200: { description: '', ...json(s) } } } } }, { schemas });
const op = (o: Objeto, mas?: Partes) => doc({ '/a': { get: { responses: {}, ...o } } }, mas);
/** «nivel regla» de cada cambio. */
const ver = (a: Documento, b: Documento) => comparar(a, b).cambios.map((c) => `${c.nivel} ${c.regla}`);
const obj = (properties: Objeto, required: string[] = [], mas: Objeto = {}): Objeto => ({ type: 'object', properties, required, ...mas });

describe('el mismo cambio rompe o no según el lado', () => {
  // [qué, antes, después, si lo manda el cliente, si lo manda la API]
  const casos: [string, unknown, unknown, string[], string[]][] = [
    ['entero a número', { type: 'integer' }, { type: 'number' }, ['compatible tipo-distinto'], ['rompe tipo-distinto']],
    ['número a entero', { type: 'number' }, { type: 'integer' }, ['rompe tipo-distinto'], ['compatible tipo-distinto']],
    ['texto a número', { type: 'string' }, { type: 'number' }, ['rompe tipo-distinto'], ['rompe tipo-distinto']],
    ['ahora nulo', { type: 'string' }, { type: ['string', 'null'] }, ['compatible ahora-nulo'], ['rompe ahora-nulo']],
    ['ya no nulo', { type: 'string', nullable: true }, { type: 'string' }, ['rompe ya-no-nulo'], ['compatible ya-no-nulo']],
    ['anyOf con nulo', { type: 'string' }, { anyOf: [{ type: 'string' }, { type: 'null' }] }, ['compatible ahora-nulo'], ['rompe ahora-nulo']],
    ['nullable de 3.0 y de 3.1 es lo mismo', { type: 'string', nullable: true }, { type: ['string', 'null'] }, [], []],
    ['valor nuevo', { enum: ['a'] }, { enum: ['a', 'b'] }, ['compatible valor-nuevo'], ['cuidado valor-nuevo']],
    ['valor quitado', { enum: ['a', 'b'] }, { enum: ['a'] }, ['rompe valor-quitado'], ['compatible valor-quitado']],
    ['valores en otro orden', { enum: ['a', 'b'] }, { enum: ['b', 'a'] }, [], []],
    ['const a enum', { const: 'a' }, { enum: ['a'], type: 'string' }, [], []],
    ['lista cerrada nueva', { type: 'string' }, { type: 'string', enum: ['a'] }, ['rompe valores-limitados'], ['compatible valores-limitados']],
    ['máximo menor', { type: 'integer', maximum: 100 }, { type: 'integer', maximum: 50 }, ['rompe limite-distinto'], ['compatible limite-distinto']],
    ['máximo mayor', { type: 'integer', maximum: 50 }, { type: 'integer', maximum: 100 }, ['compatible limite-distinto'], ['cuidado limite-distinto']],
    ['mínimo que deja de incluirse', { type: 'number', minimum: 0 }, { type: 'number', exclusiveMinimum: 0 }, ['rompe limite-distinto'], ['compatible limite-distinto']],
    ['exclusivo de 3.0 y de 3.1 es lo mismo', { type: 'number', minimum: 0, exclusiveMinimum: true }, { type: 'number', exclusiveMinimum: 0 }, [], []],
    ['largo mínimo de 0 no es un límite', { type: 'string' }, { type: 'string', minLength: 0 }, [], []],
    ['múltiplo más fino', { type: 'integer', multipleOf: 10 }, { type: 'integer', multipleOf: 5 }, ['compatible limite-distinto'], ['cuidado limite-distinto']],
    ['patrón nuevo', { type: 'string' }, { type: 'string', pattern: '^a' }, ['rompe patron-distinto'], ['compatible patron-distinto']],
    ['int32 a int64', { type: 'integer', format: 'int32' }, { type: 'integer', format: 'int64' }, ['compatible formato-distinto'], ['cuidado formato-distinto']],
    ['propiedad opcional nueva', obj({}), obj({ x: { type: 'string' } }), ['compatible propiedad-nueva'], ['compatible propiedad-nueva']],
    ['propiedad obligatoria nueva', obj({}), obj({ x: { type: 'string' } }, ['x']), ['rompe propiedad-obligatoria-nueva'], ['compatible propiedad-nueva']],
    ['propiedad obligatoria quitada', obj({ x: {} }, ['x']), obj({}), ['cuidado propiedad-quitada'], ['rompe propiedad-quitada']],
    ['propiedad opcional quitada', obj({ x: {} }), obj({}), ['cuidado propiedad-quitada'], ['cuidado propiedad-quitada']],
    ['quitada de un esquema cerrado', obj({ x: {} }, [], { additionalProperties: false }), obj({}, [], { additionalProperties: false }), ['rompe propiedad-quitada'], ['cuidado propiedad-quitada']],
    ['ahora obligatoria', obj({ x: {} }), obj({ x: {} }, ['x']), ['rompe ahora-obligatoria'], ['compatible ahora-obligatoria']],
    ['ya no obligatoria', obj({ x: {} }, ['x']), obj({ x: {} }), ['compatible ya-no-obligatoria'], ['rompe ya-no-obligatoria']],
    ['se cierra el esquema', obj({}), obj({}, [], { additionalProperties: false }), ['rompe propiedades-de-mas'], ['compatible propiedades-de-mas']],
    ['dentro de una lista', { type: 'array', items: { type: 'string' } }, { type: 'array', items: { type: 'integer' } }, ['rompe tipo-distinto'], ['rompe tipo-distinto']],
    ['solo cambia la descripción', { type: 'string', description: 'a' }, { type: 'string', description: 'b' }, [], []],
    ['allOf equivale a escribirlo junto', { allOf: [obj({ a: {} }, ['a']), obj({ b: {} })] }, obj({ a: {}, b: {} }, ['a']), [], []],
    ['readOnly no se pide', obj({}), obj({ id: { type: 'string', readOnly: true } }, ['id']), [], ['compatible propiedad-nueva']],
    ['writeOnly no se devuelve', obj({ clave: { type: 'string', writeOnly: true } }, ['clave']), obj({}), ['cuidado propiedad-quitada'], []],
    ['variante quitada', { oneOf: [{ type: 'string', title: 'A' }, { type: 'integer', title: 'B' }] }, { oneOf: [{ type: 'string', title: 'A' }] }, ['rompe variante-quitada'], ['compatible variante-quitada']],
    ['lo que no se sabe comparar se dice', { type: 'string' }, { type: 'string', not: { const: 'x' } }, ['cuidado sin-revisar'], ['cuidado sin-revisar']],
  ];
  it.each(casos)('%s', (_, a, b, alPedir, alResponder) => {
    expect(ver(pide(a), pide(b))).toEqual(alPedir);
    expect(ver(responde(a), responde(b))).toEqual(alResponder);
  });
});

describe('operaciones y parámetros', () => {
  const p = (x: Objeto) => ({ name: 'q', in: 'query', schema: { type: 'string' }, ...x });
  it.each<[string, Objeto, Objeto, string[]]>([
    ['parámetro nuevo opcional', {}, { parameters: [p({})] }, ['compatible parametro-nuevo']],
    ['parámetro nuevo obligatorio', {}, { parameters: [p({ required: true })] }, ['rompe parametro-obligatorio-nuevo']],
    ['parámetro quitado', { parameters: [p({})] }, {}, ['cuidado parametro-quitado']],
    ['ahora obligatorio', { parameters: [p({})] }, { parameters: [p({ required: true })] }, ['rompe parametro-ahora-obligatorio']],
    ['explode explícito igual al de siempre', { parameters: [p({})] }, { parameters: [p({ explode: true, style: 'form' })] }, []],
    ['otro estilo', { parameters: [p({})] }, { parameters: [p({ explode: false })] }, ['rompe parametro-otro-estilo']],
    ['encabezado con otras mayúsculas', { parameters: [p({ in: 'header', name: 'X-Uno' })] }, { parameters: [p({ in: 'header', name: 'x-uno' })] }, []],
    ['respuesta de éxito quitada', { responses: { 200: {}, 201: {} } }, { responses: { 200: {} } }, ['rompe respuesta-quitada']],
    ['error quitado', { responses: { 200: {}, 404: {} } }, { responses: { 200: {} } }, ['cuidado respuesta-quitada']],
    ['cuerpo obligatorio nuevo', {}, { requestBody: { required: true, content: {} } }, ['rompe cuerpo-nuevo']],
    ['tipo de contenido quitado', { responses: { 200: { content: { 'text/csv': {}, 'application/json': {} } } } }, { responses: { 200: { content: { 'application/json': {} } } } }, ['rompe contenido-quitado']],
    ['obsoleta', {}, { deprecated: true }, ['compatible operacion-obsoleta']],
  ])('%s', (_, a, b, espera) => expect(ver(op(a), op(b))).toEqual(espera));

  it('una operación quitada rompe y una nueva no', () => {
    const [a, b] = [doc({ '/a': { get: {}, post: {} } }), doc({ '/a': { get: {} }, '/b': { get: {} } })];
    expect(ver(a, b)).toEqual(['rompe operacion-quitada', 'compatible operacion-nueva']);
  });
  it('cambiar el nombre de un parámetro de ruta no cambia la dirección', () => {
    const r = (n: string, type = 'string') => doc({ [`/a/{${n}}`]: { parameters: [{ name: n, in: 'path', required: true, schema: { type } }], get: { responses: {} } } });
    expect(ver(r('id'), r('pedidoId'))).toEqual(['compatible parametro-renombrado']);
    expect(ver(r('id'), r('id', 'integer'))).toEqual(['rompe tipo-distinto']);
  });
});

describe('autenticación', () => {
  const s = (...security: Objeto[]) => op({ security });
  it.each<[string, Documento, Documento, string[]]>([
    ['se pide donde no se pedía', op({}), s({ llave: [] }), ['rompe autenticacion-mas-estricta']],
    ['deja de pedirse', s({ llave: [] }), op({}), ['compatible autenticacion-mas-abierta']],
    ['otra forma de entrar', s({ llave: [] }), s({ llave: [] }, { oauth: ['leer'] }), ['compatible autenticacion-mas-abierta']],
    ['un permiso más', s({ oauth: ['leer'] }), s({ oauth: ['leer', 'escribir'] }), ['rompe autenticacion-mas-estricta']],
    ['vacía en la operación anula la general', op({ security: [] }, { security: [{ llave: [] }] }), op({}), []],
  ])('%s', (_, a, b, espera) => expect(ver(a, b)).toEqual(espera));
  it('la llave cambia de lugar', () => {
    const d = (donde: string) => op({ security: [{ llave: [] }] }, { components: { securitySchemes: { llave: { type: 'apiKey', in: donde, name: 'k' } } } });
    expect(ver(d('query'), d('header'))).toEqual(['rompe autenticacion-distinta']);
  });
});

describe('componentes', () => {
  const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
  it('un cambio en un componente compartido se cuenta una vez, con sus operaciones', () => {
    const d = (type: string) => doc(Object.fromEntries(['/a', '/b', '/c'].map((r) => [r, { get: { responses: { 200: json(ref('X')) } } }])) as Objeto, { schemas: { X: obj({ v: { type } }) } });
    const { cambios } = comparar(d('string'), d('integer'));
    expect(cambios).toHaveLength(1);
    expect(cambios[0]).toMatchObject({ lugar: 'X.v', operaciones: ['GET /a', 'GET /b', 'GET /c'] });
  });
  it('si se manda y se recibe, el cambio sale una vez con su nivel más grave', () => {
    const d = (valores: string[]) => doc({ '/a': { post: { requestBody: json(ref('E')), responses: { 200: json(ref('E')) } } } }, { schemas: { E: { type: 'string', enum: valores } } });
    expect(ver(d(['a']), d(['a', 'b']))).toEqual(['cuidado valor-nuevo']);
  });
  it('un esquema que se contiene a sí mismo termina', () => {
    const nodo = (type: string) => ({ Nodo: obj({ v: { type }, hijos: { type: 'array', items: ref('Nodo') } }) });
    expect(ver(responde(ref('Nodo'), nodo('string')), responde(ref('Nodo'), nodo('integer')))).toEqual(['rompe tipo-distinto']);
  });
  it('lo escrito junto a un $ref no se le atribuye a los demás que usan el componente', () => {
    const d = (mas: Objeto) => doc({ '/a': { get: { responses: { 200: json({ ...ref('X'), ...mas }) } } }, '/b': { get: { responses: { 200: json(ref('X')) } } } } as unknown as Objeto, { schemas: { X: { type: 'string' } } });
    expect(comparar(d({}), d({ enum: ['a'] })).cambios.map((c) => c.operaciones)).toEqual([['GET /a']]);
  });
  it('1000 operaciones sobre 600 componentes enredados entre sí se comparan en segundos', () => {
    const grande = (type: string) => {
      const schemas: Objeto = {}, paths: Objeto = {};
      for (let i = 0; i < 600; i++) schemas[`S${i}`] = obj({ v: { type: i === 5 ? type : 'string' }, ...Object.fromEntries([0, 1, 2, 3].map((j) => [`p${j}`, ref(`S${(i * 7 + j) % 600}`)])) } as Objeto);
      for (let i = 0; i < 1000; i++) paths[`/r${i}`] = { get: { responses: { 200: json(ref(`S${i % 600}`)) } } };
      return doc(paths, { schemas });
    };
    const { cambios } = comparar(grande('string'), grande('integer'));
    expect(cambios.map((c) => c.lugar)).toEqual(['S5.v']);
    expect(cambios[0].operaciones.length).toBeGreaterThan(100);
  }, 10_000);
  it('pasar de escrito ahí mismo a componente no es un cambio', () => {
    expect(ver(responde(obj({ a: {} })), responde(ref('X'), { X: obj({ a: {} }) }))).toEqual([]);
  });
  it('avisa de una referencia rota, circular o a otro archivo', () => {
    const bien = responde({});
    expect(() => comparar(bien, responde(ref('No')))).toThrow(/no existe/);
    expect(() => comparar(bien, responde(ref('X'), { X: ref('X') }))).toThrow(/vueltas/);
    expect(() => comparar(bien, responde({ $ref: 'otro.yaml#/X' }))).toThrow(/otros archivos/);
  });
  it('no confunde nombres como «constructor» con lo heredado', () => {
    expect(ver(responde(obj({}, [])), responde(obj({ constructor: { type: 'string' } } as unknown as Objeto)))).toEqual(['compatible propiedad-nueva']);
    expect(() => comparar(bienVacio, responde(ref('toString')))).toThrow(/no existe/);
  });
  const bienVacio = responde({});
});

describe('versión', () => {
  const v = (de: string, a: string, rompe: boolean) => comparar(doc({ '/a': { get: {} } }, { version: de }), doc(rompe ? {} : { '/a': { get: {} }, '/b': { get: {} } }, { version: a })).version.alcanza;
  it('dice si el número alcanza según semver', () => {
    expect(v('1.4.0', '1.5.0', true)).toBe(false);
    expect(v('1.4.0', '2.0.0', true)).toBe(true);
    expect(v('0.4.0', '0.5.0', true)).toBe(true);
    expect(v('1.4.0', '1.4.1', false)).toBe(false);
    expect(v('1.4.0', '1.5.0', false)).toBe(true);
    expect(v('2.0.0', '1.0.0', true)).toBe(false);
  });
});

describe('lectura', () => {
  it('lee JSON y YAML', () => {
    expect(leer('{"openapi":"3.0.0","info":{"title":"A"},"paths":{}}').titulo).toBe('A');
    expect(leer('openapi: 3.1.0\ninfo: { title: B, version: 2 }\npaths: {}').titulo).toBe('B');
  });
  it.each([
    ['', /vacío/], ['{', /JSON/], ['a: [', /YAML/], ['hola', /No parece/], ['swagger: "2.0"', /Swagger/], ['info: {}', /openapi/], ['openapi: 3.0.0\npaths: []', /paths/],
    ['openapi: 3.0.0\na: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c]', /alias/],
  ])('rechaza con un mensaje claro: %j', (t, error) => {
    expect(() => leer(t)).toThrow(ErrorDeLectura);
    expect(() => leer(t)).toThrow(error);
  });
});

describe('ejemplo e informe', () => {
  const abrir = (n: string) => leer(readFileSync(new URL(`../../ejemplos/${n}.yaml`, import.meta.url), 'utf8'));
  const r = comparar(abrir('antes'), abrir('despues'));
  it('encuentra lo que rompe en el ejemplo', () => {
    expect(r.cambios.filter((c) => c.nivel === 'rompe').map((c) => `${c.regla}@${c.lugar}`).sort()).toEqual([
      'limite-distinto@parámetro limite (consulta)', 'operacion-quitada@operación', 'propiedad-obligatoria-nueva@PedidoNuevo.direccion', 'tipo-distinto@Pedido.total', 'ya-no-obligatoria@Pedido.total',
    ]);
    expect(sobreVersion(r)).toMatch(/versión mayor.*1\.4\.0 a 1\.5\.0: se queda corta/);
  });
  it('comparado consigo mismo no hay cambios', () => {
    const igual = comparar(abrir('antes'), abrir('antes'));
    expect(igual.cambios).toEqual([]);
    expect(igual.version.pide).toBe('ninguna');
  });
  it('se puede ignorar una regla, o solo en un lugar', () => {
    expect(filtrar(r, ['operacion-quitada', 'limite-distinto@parámetro limite (consulta)']).cuenta.rompe).toBe(3);
    expect(resumen(filtrar(r, r.cambios.map((c) => c.regla)))).toMatch(/No hay cambios/);
  });
  it('los nombres de la especificación no se vuelven formato ni órdenes de la terminal', () => {
    const malo = '<img src=x>](http://x) @alguien `a`\u001b[2J';
    const x = comparar(responde(obj({ [malo]: {} }, [malo])), responde(obj({})));
    expect(enMarkdown(x)).not.toMatch(/(?<!\\)<img|@alguien/);
    expect(enTexto(x)).not.toContain('\u001b');
  });
});
