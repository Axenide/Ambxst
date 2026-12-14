# Ambxst como sitio estático

Se integraron el fondo, la barra y los paneles en `index.html` y se eliminaron los fragmentos que dependían de `ax-include`. Se conservaron los roles de capa de AXTML y los atributos que usa JavaScript. La barra vuelve a usar máscaras CSS con los SVG del submódulo Phosphor, que permanece fijado a la misma revisión.

Así, un navegador estándar y AXTML pueden cargar la misma página y los mismos recursos desde una URL HTTP, sin un paso de composición específico de AXTML. El [README](README.md#run-locally) explica cómo servir la raíz del repositorio. `axtml serve` queda como herramienta de previsualización, no como servidor de producción.

## Coste medido

En esta máquina, se midió durante 15 segundos en estado estable, tras unos 4 segundos de calentamiento desde la detección de las capas, sin recarga automática:

| Modo | Memoria PSS |
| --- | ---: |
| AXTML con `file://` | 212,6 MiB |
| AXTML con HTTP | 216,2 MiB |
| Servidor HTTP mínimo en Go, proceso aparte | 10,1 MiB |
| Total en modo HTTP | 226,4 MiB |

El modo HTTP usó unos 13,8 MiB más en total. AXTML usó un 0,4 % de un núcleo en ambos modos; no se detectó consumo de CPU del servidor. El usuario confirmó previamente que los iconos se veían por HTTP. El coste medido no justificaba mantener la abstracción. Estas cifras corresponden al servidor mínimo en Go, no al ejemplo con Python del README.
