import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// La licencia de yaml (ISC) pide que su aviso acompañe a cada copia.
const YAML = readFileSync('node_modules/yaml/LICENSE', 'utf8').replaceAll('\r', '').trim();

/** Junta la terminal y su lector de YAML en un solo archivo: la acción corre sin instalar nada. */
export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'src/cli/pacto.ts',
    outDir: 'accion',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    rollupOptions: { output: { entryFileNames: 'pacto.mjs', banner: `#!/usr/bin/env node\n/*! Pacto, licencia MIT. Incluye yaml:\n${YAML}\n*/` } },
  },
  ssr: { noExternal: true },
});
