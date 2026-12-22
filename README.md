<img src="public/favicon.svg" width="72" height="72" alt="">

# Pacto

**¿Este cambio rompe a quien ya usa tu API?** Pacto compara dos versiones de una especificación OpenAPI y te dice qué se rompe, a quién le pasa y qué número de versión toca.

**Úsalo en la web:** https://christianivandev.github.io/pacto/

También funciona en la terminal y como acción de GitHub. En los tres casos tus archivos se quedan donde están: no se mandan a ningún servidor.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/principal-oscuro.png">
  <img alt="Pacto con dos versiones de una API de pedidos: cinco cambios rompen a los clientes, cada uno con su razón y las operaciones a las que afecta" src="docs/principal-claro.png">
</picture>

## En cada pull request

```yaml
# .github/workflows/pacto.yml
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
          despues: openapi.yaml
```

Si algo rompe, el trabajo falla y el detalle queda en su resumen. No necesita permisos de escritura ni secretos, y no instala nada: la acción es [un solo archivo](accion/pacto.mjs).

| Entrada | Qué es |
| --- | --- |
| `antes`, `despues` | Un archivo, o `revisión:archivo` de git |
| `falla-con` | `rompe` (normal), `cuidado` o `nunca` |
| `ignorar` | Reglas que no cuentan, separadas por comas. `tipo-distinto@Pedido.total` ignora esa regla solo ahí |

Deja tres salidas: `rompen`, `cuidado` y `version` (`mayor`, `menor`, `parche` o `ninguna`).

## En la terminal

Necesitas Node 20 o posterior.

```sh
npx github:ChristianIvanDev/pacto antes.yaml despues.yaml
npx github:ChristianIvanDev/pacto origin/main:openapi.yaml openapi.yaml --formato markdown
```

Termina con 0 si se puede publicar, 1 si algo rompe y 2 si no se pudo comparar. Cada cambio trae entre corchetes el nombre de su regla.

## Cómo decide

El mismo cambio puede romper o no **según quién manda el dato**:

| Cambio | Si lo manda el cliente | Si lo devuelve la API |
| --- | --- | --- |
| De entero a número | Compatible: los enteros siguen valiendo | **Rompe**: puede llegar 1.5 |
| Propiedad obligatoria nueva | **Rompe**: nadie la manda todavía | Compatible |
| Deja de ser obligatoria | Compatible | **Rompe**: quien la lee cuenta con ella |
| Un valor más en un `enum` | Compatible | Con cuidado: hay clientes que solo contemplan los de antes |
| Máximo más bajo | **Rompe** | Compatible |

- **Rompe**: un cliente que cumple la especificación de antes va a fallar.
- **Con cuidado**: depende de cómo esté hecho el cliente, o Pacto no puede saberlo. Prefiere decirlo a callarlo.
- **Compatible**: nadie tiene que cambiar nada.

También revisa operaciones, parámetros, tipos de contenido, códigos de respuesta y autenticación. No marca lo que es lo mismo escrito de otra forma: `nullable` de 3.0 y `null` de 3.1, `allOf`, un esquema que pasó a ser componente, o `/pedidos/{id}` que ahora es `/pedidos/{pedidoId}`.

## Cómo está hecho

El motor ([`src/core`](src/core)) no tiene dependencias salvo el lector de YAML, y es el mismo en la web, la terminal y la acción.

Cada componente se compara una sola vez y después solo se recorre quién usa a quién. La primera versión lo recorría todo por cada operación: con 1,000 operaciones y 600 componentes enredados entre sí no terminaba en 90 segundos. Ahora tarda menos de uno, y una prueba lo cuida.

Los nombres de una especificación ajena no se vuelven formato, menciones ni órdenes de la terminal en el informe, y las revisiones de git se leen sin pasar por un intérprete de comandos.

```sh
npm install
npm run dev      # la página
npm test         # 77 pruebas
npm run accion   # rehace accion/pacto.mjs; el CI revisa que esté al día
```

## Qué no hace

- No lee Swagger 2.0 ni referencias a otros archivos. Une la especificación antes de compararla.
- `not`, `if/then/else`, `patternProperties` y otras palabras poco comunes de JSON Schema se marcan «con cuidado» para que las revises.
- Solo ve lo que está escrito. Si la API cambia de comportamiento y la especificación no lo dice, Pacto tampoco.

Para comparar **respuestas JSON** en lugar de especificaciones está [Cotejo](https://github.com/ChristianIvanDev/cotejo), y para **esquemas SQL**, [Migra](https://github.com/ChristianIvanDev/migra).

## Descargo de responsabilidad

Es una herramienta de apoyo y se ofrece tal cual, sin garantía. No sustituye las pruebas de tu API ni hablar con quienes la usan. La página pide aceptar este descargo antes de usarla.

## Licencia

MIT. Incluye [yaml](https://github.com/eemeli/yaml) (ISC).
