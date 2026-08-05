/**
 * `npm run demo`: la misma aplicación, en el puerto 3000 y con la base en la
 * carpeta de datos del usuario.
 *
 * La implementación está en [`src/app/servidor.ts`](../src/app/servidor.ts). Acá
 * no hay lógica a propósito: una segunda copia del servidor se desincroniza de la
 * primera y termina probándose algo distinto de lo que se distribuye.
 */

import { arrancar } from '../src/app/servidor.ts';

const app = await arrancar({ puerto: Number(process.env['PORT'] ?? 3000) });

console.log(`Demo en ${app.url}`);
console.log(`Base de datos: ${app.rutaBase}`);

const salir = (): void => void app.cerrar().then(() => process.exit(0));
process.on('SIGINT', salir);
process.on('SIGTERM', salir);
