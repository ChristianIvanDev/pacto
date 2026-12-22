import { useDeferredValue, useMemo, useState } from 'react';
import ANTES from '../ejemplos/antes.yaml?raw';
import DESPUES from '../ejemplos/despues.yaml?raw';
import { Aviso, abrirDescargo } from './Aviso';
import { comparar, type Resultado } from './core/comparar';
import { enMarkdown, resumen, sobreVersion, TITULO } from './core/informe';
import { ErrorDeLectura, leer, LIMITE, type Documento } from './core/lector';
import type { Nivel } from './core/tipos';

const REPO = 'https://github.com/ChristianIvanDev/pacto';
const NIVELES: Nivel[] = ['rompe', 'cuidado', 'compatible'];
const TOPE = 300;
const FLUJO = `# .github/workflows/pacto.yml
on: pull_request
permissions:
  contents: read
jobs:
  pacto:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: ChristianIvanDev/pacto@v1
        with:
          antes: origin/main:openapi.yaml
          despues: openapi.yaml`;

type Lectura = { doc: Documento; error?: undefined } | { doc?: undefined; error: string };
const intentar = (t: string): Lectura => {
  try {
    return { doc: leer(t) };
  } catch (e) {
    if (e instanceof ErrorDeLectura) return { error: e.message };
    throw e;
  }
};

export function App() {
  const [antes, setAntes] = useState(ANTES);
  const [despues, setDespues] = useState(DESPUES);
  const [ver, setVer] = useState<Nivel | null>(null);
  const [copiado, setCopiado] = useState('');
  const [ta, tb] = [useDeferredValue(antes), useDeferredValue(despues)];
  const la = useMemo(() => intentar(ta), [ta]);
  const lb = useMemo(() => intentar(tb), [tb]);
  const { r, error } = useMemo<{ r?: Resultado; error?: string }>(() => {
    if (!la.doc || !lb.doc) return {};
    try {
      return { r: comparar(la.doc, lb.doc) };
    } catch (e) {
      if (e instanceof ErrorDeLectura) return { error: e.message };
      throw e;
    }
  }, [la, lb]);

  // Un nivel que se quedó sin cambios deja de filtrar, para no mostrar una lista vacía sin razón
  const nivel = ver && r?.cuenta[ver] ? ver : null;
  const cambios = r ? r.cambios.filter((c) => !nivel || c.nivel === nivel) : [];
  const grave = r?.cuenta.rompe ? 'rompe' : r?.cuenta.cuidado ? 'cuidado' : 'compatible';

  const copiar = async () => {
    if (!r) return;
    try {
      await navigator.clipboard.writeText(enMarkdown(r));
      setCopiado('Copiado');
    } catch {
      setCopiado('No se pudo copiar');
    }
    setTimeout(() => setCopiado(''), 1800);
  };

  return (
    <div className="app">
      <header className="cabecera">
        <a className="marca" href="./"><img src="favicon.svg" alt="" width="30" height="30" />Pacto</a>
        <a className="boton" href="#repo">Usarlo en GitHub</a>
      </header>

      <main className="contenido">
        <div className="intro">
          <h1>¿Este cambio rompe a quien ya usa tu API?</h1>
          <p>Pega la versión publicada y la nueva de tu OpenAPI. Pacto te dice qué se rompe, a quién le pasa y qué número de versión toca. Todo ocurre en tu navegador.</p>
        </div>

        <div className="entradas">
          <Entrada id="antes" titulo="Publicada" valor={antes} alCambiar={setAntes} lectura={la} />
          <Entrada id="despues" titulo="Nueva" valor={despues} alCambiar={setDespues} lectura={lb} />
        </div>
        <div className="acciones">
          <button type="button" className="boton boton--chico" onClick={() => { setAntes(despues); setDespues(antes); }}>Intercambiar</button>
          <button type="button" className="boton boton--chico" onClick={() => { setAntes(''); setDespues(''); }}>Vaciar</button>
          {(antes !== ANTES || despues !== DESPUES) && <button type="button" className="boton boton--chico" onClick={() => { setAntes(ANTES); setDespues(DESPUES); }}>Volver al ejemplo</button>}
        </div>

        <section aria-label="Resultado" aria-live="polite">
          {error && <p className="entrada__error">{error}</p>}
          {!r && !error && <p className="vacio">Aquí saldrá la comparación cuando las dos versiones se puedan leer.</p>}
          {r && (
            <>
              <div className={`veredicto veredicto--${grave}`}>
                <h2>{resumen(r)}</h2>
                <p>{sobreVersion(r)}</p>
              </div>
              {r.cambios.length > 0 && (
                <>
                  <div className="barra">
                    <div className="filtros" role="group" aria-label="Mostrar">
                      <button type="button" className="filtro" aria-pressed={!nivel} onClick={() => setVer(null)}>Todos<span>{r.cambios.length}</span></button>
                      {NIVELES.map((n) => <button key={n} type="button" className="filtro" disabled={!r.cuenta[n]} aria-pressed={nivel === n} onClick={() => setVer(n)}>{TITULO[n]}<span>{r.cuenta[n]}</span></button>)}
                    </div>
                    <button type="button" className="boton boton--chico" onClick={() => void copiar()}>{copiado || 'Copiar en Markdown'}</button>
                  </div>
                  <ul className="cambios">
                    {cambios.slice(0, TOPE).map((c) => (
                      <li key={`${c.regla}${c.nivel}${c.lugar}${c.mensaje}${c.operaciones[0]}`} className="cambio">
                        <span className={`nivel nivel--${c.nivel}`}>{TITULO[c.nivel]}</span>
                        <div>
                          <p className="cambio__que"><strong>{c.lugar}</strong> · {c.mensaje}</p>
                          {c.porque && <p className="cambio__porque">{c.porque}</p>}
                          {c.operaciones.length > 0 && (
                            <p className="cambio__donde">
                              {c.operaciones.slice(0, 6).map((o) => <span key={o}>{o}</span>)}
                              {c.operaciones.length > 6 && <span>y {c.operaciones.length - 6} más</span>}
                            </p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                  {cambios.length > TOPE && <p className="tenue">Se muestran {TOPE} de {cambios.length}. Cópialos en Markdown para verlos todos.</p>}
                </>
              )}
            </>
          )}
        </section>

        <section className="repo" id="repo" aria-labelledby="t-repo">
          <div>
            <h2 id="t-repo">Que avise en cada pull request</h2>
            <p>Agrega este archivo y Pacto detiene el cambio si rompe a alguien. El detalle queda en el resumen del trabajo.</p>
            <p>También corre en la terminal: <code>npx github:ChristianIvanDev/pacto antes.yaml despues.yaml</code></p>
            <a className="boton" href={REPO} target="_blank" rel="noopener">Documentación y código</a>
          </div>
          <pre tabIndex={0} aria-label="Archivo para GitHub Actions">{FLUJO}</pre>
        </section>
      </main>

      <Aviso
        clave="pacto:descargo:v1"
        nombre="Pacto"
        fuenteOficial="las pruebas de tu API y con quienes la usan"
        especificos={[<>Solo compara lo que dice la especificación. <strong>Un cambio en el comportamiento que no esté escrito ahí no se ve.</strong></>]}
      />
      <footer className="pie">
        <p>Tus archivos no salen de tu navegador ni se guardan. <button type="button" className="enlace-descargo" onClick={abrirDescargo}>Descargo de responsabilidad</button>. <a href={REPO} target="_blank" rel="noopener">Código en GitHub</a></p>
      </footer>
    </div>
  );
}

function Entrada({ id, titulo, valor, alCambiar, lectura }: { id: string; titulo: string; valor: string; alCambiar: (t: string) => void; lectura: Lectura }) {
  const [encima, setEncima] = useState(false);
  const [aviso, setAviso] = useState('');
  const abrir = async (f?: File) => {
    if (!f) return;
    if (f.size > LIMITE) return setAviso(`${f.name} pasa de 20 MB.`);
    setAviso('');
    alCambiar(await f.text());
  };
  const error = aviso || (valor.trim() ? lectura.error : '');
  return (
    <div
      className={`entrada ${encima ? 'entrada--suelta' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setEncima(true); }}
      onDragLeave={() => setEncima(false)}
      onDrop={(e) => { e.preventDefault(); setEncima(false); void abrir(e.dataTransfer.files[0]); }}
    >
      <div className="entrada__cabeza">
        <label htmlFor={id}>{titulo}{lectura.doc && <small>{lectura.doc.version}</small>}</label>
        <label className="boton boton--chico" tabIndex={-1}>
          Abrir archivo
          <input type="file" className="oculto" accept=".json,.yaml,.yml" onChange={(e) => { void abrir(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      </div>
      <textarea id={id} value={valor} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="Pega aquí el OpenAPI en YAML o JSON, o suelta el archivo" onChange={(e) => { setAviso(''); alCambiar(e.target.value); }} />
      {error && <p className="entrada__error" role="alert">{error}</p>}
    </div>
  );
}
