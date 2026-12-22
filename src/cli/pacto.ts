import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { comparar } from '../core/comparar.ts';
import { enMarkdown, enTexto, filtrar, resumen } from '../core/informe.ts';
import { ErrorDeLectura, leer, LIMITE } from '../core/lector.ts';

const AYUDA = `Pacto compara dos versiones de una especificación OpenAPI 3 y avisa qué rompe.

  pacto <antes> <despues> [opciones]

Cada una es un archivo JSON o YAML, o «revisión:archivo» de git:

  pacto origin/main:openapi.yaml openapi.yaml

  --formato texto|json|markdown   Cómo se escribe el resultado (texto)
  --falla-con rompe|cuidado|nunca Desde qué nivel termina con error (rompe)
  --ignorar regla[@lugar]         No cuenta esa regla; se puede repetir o separar con comas
  --ayuda

Termina con 0 si se puede publicar, 1 si no, y 2 si no se pudo comparar.`;

class ErrorDeUso extends Error {}

function abrir(origen: string) {
  let contenido: string;
  if (existsSync(origen)) contenido = readFileSync(origen, 'utf8');
  else {
    const m = /^([^:]+):(.+)$/.exec(origen);
    if (!m) throw new ErrorDeUso(`No existe ${origen}.`);
    if (m[1].startsWith('-')) throw new ErrorDeUso(`«${m[1]}» no es una revisión de git.`);
    try {
      // Sin intérprete de comandos: lo que diga el argumento nunca se ejecuta.
      contenido = execFileSync('git', ['show', `${m[1]}:${m[2]}`], { encoding: 'utf8', maxBuffer: LIMITE * 2, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      throw new ErrorDeUso(`No se pudo leer ${m[2]} en la revisión ${m[1]}. En GitHub Actions, usa «fetch-depth: 0» en actions/checkout.`);
    }
  }
  try {
    return leer(contenido);
  } catch (e) {
    if (e instanceof ErrorDeLectura) throw new ErrorDeUso(`${origen}: ${e.message}`);
    throw e;
  }
}

function elegir<T extends string>(valor: string, opciones: readonly T[], nombre: string): T {
  if ((opciones as readonly string[]).includes(valor)) return valor as T;
  throw new ErrorDeUso(`${nombre} debe ser ${opciones.join(', ')}; llegó «${valor}».`);
}

function correr(): number {
  const accion = process.env.GITHUB_ACTIONS === 'true' && process.env.INPUT_ANTES !== undefined;
  const entrada = (n: string) => process.env[`INPUT_${n.toUpperCase()}`] ?? '';
  const args = accion
    ? [entrada('antes'), entrada('despues'), `--falla-con=${entrada('falla-con') || 'rompe'}`, `--ignorar=${entrada('ignorar')}`]
    : process.argv.slice(2);
  let leido;
  try {
    leido = parseArgs({
      args, allowPositionals: true,
      options: { formato: { type: 'string', default: 'texto' }, 'falla-con': { type: 'string', default: 'rompe' }, ignorar: { type: 'string', multiple: true, default: [] }, ayuda: { type: 'boolean', short: 'h' } },
    });
  } catch (e) {
    throw new ErrorDeUso((e as Error).message);
  }
  const { values: v, positionals: p } = leido;
  if (v.ayuda) return console.log(AYUDA), 0;
  if (p.length !== 2 || !p[0] || !p[1]) throw new ErrorDeUso(`Faltan los dos archivos.\n\n${AYUDA}`);
  const formato = elegir(v.formato, ['texto', 'json', 'markdown'] as const, '--formato');
  const falla = elegir(v['falla-con'], ['rompe', 'cuidado', 'nunca'] as const, 'falla-con');
  const ignorar = v.ignorar.flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean);

  let r;
  try {
    r = filtrar(comparar(abrir(p[0]), abrir(p[1])), ignorar);
  } catch (e) {
    if (e instanceof ErrorDeLectura) throw new ErrorDeUso(e.message);
    throw e;
  }
  if (formato === 'json') console.log(JSON.stringify({ cuenta: r.cuenta, version: r.version, cambios: r.cambios }, null, 2));
  else if (formato === 'markdown') console.log(enMarkdown(r));
  else console.log(enTexto(r, accion || (process.stdout.isTTY && !process.env.NO_COLOR)));

  const mal = falla !== 'nunca' && (r.cuenta.rompe > 0 || (falla === 'cuidado' && r.cuenta.cuidado > 0));
  if (accion) {
    const { GITHUB_STEP_SUMMARY: hoja, GITHUB_OUTPUT: salida } = process.env;
    if (hoja) appendFileSync(hoja, `${enMarkdown(r).slice(0, 900_000)}\n`);
    if (salida) for (const [k, x] of [['rompen', r.cuenta.rompe], ['cuidado', r.cuenta.cuidado], ['version', r.version.pide]]) {
      const fin = randomUUID();
      appendFileSync(salida, `${k}<<${fin}\n${x}\n${fin}\n`);
    }
    if (mal) console.log(`::error title=Pacto::${resumen(r)}. El detalle está en el resumen del trabajo.`);
  }
  return mal ? 1 : 0;
}

try {
  process.exitCode = correr();
} catch (e) {
  if (!(e instanceof ErrorDeUso)) throw e;
  // Un salto de línea en el mensaje no puede escribir otra orden de Actions.
  console.error(`pacto: ${e.message.replace(/^::/gm, ' ::')}`);
  process.exitCode = 2;
}
