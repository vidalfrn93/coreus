# COREUS — proyecto listo para desplegar

Este proyecto ya está probado: `npm install && npm run build` corre sin errores y genera
una PWA instalable (service worker + manifest incluidos).

## 1. Subirlo a Vercel (recomendado, gratis para este uso)

**Opción A — desde la web, sin terminal:**
1. Subí esta carpeta a un repo de GitHub (podés arrastrar los archivos en github.com/new).
2. Entrá a [vercel.com](https://vercel.com), "Add New Project", conectá ese repo.
3. Vercel detecta Vite automáticamente. Tocá **Deploy**. Listo — te da una URL tipo
   `cue-sheet-tuusuario.vercel.app`.

**Opción B — desde la terminal:**
```bash
npm install -g vercel
cd cue-sheet-app
vercel
```
Seguís las preguntas (login, nombre de proyecto) y en ~1 minuto tenés la URL pública.

## 2. Instalarla como app

Una vez que tiene una URL real con HTTPS (Netlify, Vercel…):

- **iPad / iPhone (Safari, tiene que ser Safari):** abrís el link → Compartir (□↑) →
  "Agregar a pantalla de inicio" → Agregar. Abrí el ícono COREUS: abre a pantalla completa.
- **Tablet / celular Android (Chrome):** Menú ⋮ → "Instalar app" o "Agregar a pantalla principal".
- **Compu (Chrome/Edge):** ícono de instalar en la barra de direcciones → "Instalar".

La primera vez abrila con internet unos segundos: queda guardada y después funciona sin conexión.

## 3. Sobre el guardado

Todo se guarda en el dispositivo, en IndexedDB (ver `src/storagePolyfill.js`), que en tablet
permite cientos de MB: entran la canción (hasta ~15MB) y muchas piezas. Los datos viejos que
estaban en `localStorage` se migran solos.

- **Cada dispositivo tiene su propio guardado.** Para pasar un trabajo a otro: DESCARGAR
  (en iPad abre Compartir → "Guardar en Archivos") y en el otro dispositivo IMPORTAR.
- **iPad:** usala instalada en la pantalla de inicio. Si se usa sólo desde Safari como página
  web, Safari puede borrar los datos de sitios que no se abren en varias semanas.
- Para que el equipo comparta de verdad entre dispositivos: `src/supabaseStorageAdapter.example.js`.

## 4. Tablet y funciones de diseño 2026

- **Modo escenario** (paso 3): en tablet se abre solo. El escenario ocupa la pantalla y los
  controles flotan encima: barra superior (vistas, guardado, cruces, SALIR), herramientas a la
  izquierda (ELENCO, LUCES, FORMAS, SIGUIENTE, IMÁN, BALANCE, deshacer/rehacer), inspector del
  bailarín a la derecha y reproducción con count abajo. "⤡ SALIR" vuelve a la vista clásica y la
  app recuerda la elección en ese dispositivo.
- **Formaciones rápidas** (✦): línea, dos líneas, V, diagonal, círculo y bloque, con separación,
  giro y apertura. Tocá el escenario para mover el centro; se ve dónde queda cada uno antes de
  aplicar. El principal va a la punta.
- **Siguiente marca en fantasma**, **hacia dónde mira** cada bailarín (flechas en el inspector o en
  el panel) y **aviso de cruces** (⚠, tocalo para ir al momento).
- **Tira de formaciones** sobre la línea de tiempo y **imán al count** (las marcas caen justo en
  el tiempo musical).
- **Balance del elenco** (📊): mapa de calor y cuánto tiempo pasa cada uno adelante, en el medio
  o atrás, con alertas.
- **Modo bailarín**: count gigante, instrucción "AHORA", loop de la frase, velocidad 0.5×/0.75×/1×,
  espejo y ±2 counts. Si la pieza tiene la canción guardada, suena también acá.

## 5. Movimiento por formaciones y tutorial (diciembre 2026)

- **Formaciones**: la coreo es una secuencia de cuadros. ＋ FORMACIÓN copia la actual 8 counts después y se arrastra solo a quien cambia; la app arma los traslados.
- **Arrastre directo** de bailarines (sin seleccionar antes), **⬚ LAZO** para mover a varios juntos y **〰 TRAZO** para dibujar recorridos.
- **Barra de counts** (frases de 8) con opción de volver a segundos.
- **⇄ TRANSICIÓN**: juntos, canon u ola, "llegan en N counts", suave, evitar choques, correr la formación.
- **✦ FORMAS** con reparto **automático** (método húngaro: menor recorrido total) o **manual** (lugar → bailarín).
- **Acomodar**: en fila, en columna, repartir, espejar, flechitas de 10 cm, espejo con pareja; imán a la grilla.
- **Tutorial**: bienvenida, recorrido inicial y 10 guías por tema que se practican en la app; ayudas de primera vez.
- Datos nuevos en las marcas (compatibles con proyectos viejos): `win` (ventana de movimiento del tramo) y `via` (punto de paso de un trazo o grabación, no cuenta como formación).

## Desarrollo local

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # genera /dist listo para producción
npm run preview   # sirve /dist localmente para probar el build final
```

## Checklist para probar en tablet real
1. Abrí la URL en Safari/Chrome → Compartir → "Agregar a pantalla de inicio".
2. Girá la tablet (vertical/apaisado): el escenario debe verse entero, sin scroll horizontal.
3. Paso 3: tocá el escenario para marcar posición, arrastrá un bailarín, GRABAR arrastrando.
4. Doble toque sobre un nombre (plataforma/bailarín/luz) para renombrar.
5. Cargar canción, reproducir, probar vista libre (arrastrar con un dedo = rotar).
6. Modo bailarín en otra tablet (recordá: sin Supabase cada dispositivo guarda aparte).
