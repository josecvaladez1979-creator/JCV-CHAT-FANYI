# 🌐 JCV CHAT FĀNYÌ

Chat multilingüe con traducción por IA, notas de voz, llamadas y videollamadas. Funciona como aplicación web instalable (PWA).

> Este documento describe lo que la aplicación **hace hoy**. Las funciones que aún no existen están en [Pendiente](#-pendiente-y-límites-conocidos).

## ✨ Qué hace

**Chat**
- Mensajes en tiempo real (Server-Sent Events), reacciones, indicador de escritura, canales públicos y privados.
- **Cifrado de extremo a extremo opcional**: AES-GCM de 256 bits en el navegador, con clave derivada de una frase secreta (PBKDF2). Los mensajes cifrados salen sin texto en claro; no se traducen ni admiten notas de voz.
- 12 idiomas: español (MX), inglés, chino simplificado, japonés, francés, alemán, portugués, italiano, ruso, coreano, árabe y polaco.

**Traducción con IA**
- Cada mensaje se traduce al idioma de quien lo lee. **Chatear en el mismo idioma es gratis.** Paga quien envía.
- Modelo principal y modelo de respaldo configurables (`TEXT_MODEL`, `TEXT_MODEL_FALLBACK`) en SiliconFlow. La página de administración tiene un **laboratorio** para comparar modelos en los 12 idiomas.

**Notas de voz**
- Hasta 2 minutos. Se guardan en **Cloudflare R2 (bucket privado)** y **se borran solas a los 4 días**, junto con su mensaje.
- Si en el canal hay otros idiomas, se transcriben (Groq u otro servicio compatible con OpenAI) y se traducen; paga quien envía.

**Llamadas y videollamadas**
- De persona a persona (WebRTC), con servidor TURN de Cloudflare. El audio y el video **no pasan por el servidor**; este solo pasa las señales y no guarda nada.
- Aviso al teléfono con la app cerrada (notificaciones push). Cobro por minuto iniciado a quien llama.

**Cuenta**
- Registro e inicio de sesión (JWT de corta duración + sesión renovable), recuperación de contraseña **automática por correo** (Brevo o Resend), eliminación de cuenta con borrado de datos propios.

**Saldo y pagos**
- Recargas con Stripe; el saldo tiene vigencia. Libro de movimientos que no se edita ni se borra, y registros fiscales de ventas.
- Las cuentas de **administrador no pagan** nada (`ADMIN_FREE_USAGE=off` para que paguen y poder probar el cobro). El administrador puede **regalar saldo** a cuentas de prueba desde `/admin-usuarios.html`.

### Tarifas (centavos de MXN, definidas en `server/catalog.ts`)

| Servicio | Tarifa |
|---|---|
| Traducción de texto | 100 por cada 1,000 caracteres |
| Nota de voz con traducción | 250 por minuto (proporcional por segundo) |
| Llamada de voz | 100 por minuto iniciado |
| Videollamada | 200 por minuto iniciado |

Las llamadas de menos de 10 segundos no se cobran. Notas de voz en el mismo idioma: gratis.

## 🏗️ Tecnología

React 18 + Vite + Tailwind (cliente) · Node.js + Express + `tsx` (servidor) · PostgreSQL con Prisma 5 (Neon) · Cloudflare R2 y TURN · SiliconFlow (traducción) · Stripe · Web Push.

```
src/            Cliente (React): componentes, servicios, utilidades
server/         Servidor: rutas (routes/), reglas puras (*-rules.ts), servicios
prisma/         Esquema de la base de datos y semilla
public/         Service worker, manifiesto, páginas de administración y diagnóstico
```

Las reglas importantes (cobros, tarifas, límites, validaciones) están en archivos `*-rules.ts` sin dependencias de base de datos, para poder probarlas aisladas.

## 🚀 Instalación local

```bash
npm install
cp .env.example .env        # completa DATABASE_URL, JWT_ACCESS_SECRET y JWT_REFRESH_SECRET
npx prisma generate
npx prisma db push
npm run dev                 # servidor en http://localhost:3000
```

Scripts: `npm run dev` · `npm run build` · `npm start` · `npm run lint` (chequeo de tipos) · `npm run db:studio`.

## ☁️ Despliegue (Render)

- **Build command:** `npm install && npx prisma generate && npx prisma db push && npm run build`
- **Start command:** `npm start`
- Render despliega solo cuando llega un cambio a `main`. GitHub Actions solo revisa tipos y compilación.
- Tras el primer arranque con `ADMIN_BOOTSTRAP_EMAIL` y `ADMIN_BOOTSTRAP_PASSWORD`, **bórralas de Render**.

### Variables de entorno

La lista completa y comentada está en [`.env.example`](./.env.example). Resumen:

| Grupo | Variables |
|---|---|
| Base y sesiones | `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `APP_URL`, `ALLOWED_ORIGINS` |
| Traducción | `FEATURE_TRANSLATION=on`, `SILICONFLOW_API_KEY`, `TEXT_MODEL`, `TEXT_MODEL_FALLBACK` |
| Notas de voz | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `ASR_API_KEY` |
| Llamadas | `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN` |
| Correos | `BREVO_API_KEY` o `RESEND_API_KEY`, `MAIL_FROM`, `MAIL_FROM_NAME` |
| Pagos | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` y los precios de `.env.example` |
| Administración | `ADMIN_BOOTSTRAP_EMAIL`, `ADMIN_BOOTSTRAP_PASSWORD` (temporales), `ADMIN_FREE_USAGE` |
| Opcionales | `MESSAGE_RETENTION_DAYS` (borrado automático de mensajes) |

Cada función se apaga sola si faltan sus variables: la aplicación sigue funcionando sin ella.

## 🛠️ Administración

- `/admin-usuarios.html`: recuperar cuentas, **regalar saldo**, **laboratorio de traducción**, estadísticas y borrado de mensajes antiguos.
- `/diagnostico.html`: revisa archivos de la aplicación, instalación, avisos y estado del servidor.

## 🔒 Privacidad y datos

- Notas de voz: se borran a los 4 días (archivo y mensaje). Las llamadas no se graban ni se guardan.
- Los textos y las notas de voz se envían a proveedores de IA (SiliconFlow y el servicio de transcripción) para traducirse.
- Al eliminar la cuenta se borran sus datos personales. Se **conservan, sin vínculo con la cuenta**, el libro de movimientos del saldo y los registros fiscales de ventas.
- Revisa con un abogado el aviso de privacidad y los términos antes de abrir al público.

## ⚠️ Pendiente y límites conocidos

- Las llamadas van de teléfono a teléfono: el servidor puede ordenar colgar pero no cortar a la fuerza una aplicación modificada.
- Quien recibe una llamada necesita la app abierta o los avisos activados.
- Todavía no existe la traducción de voz en vivo durante llamadas ni la traducción de contratos (tarifas definidas pero sin aplicar).
- La traducción y la transcripción con IA pueden equivocarse.
- Sin licencia publicada: añade un archivo `LICENSE` antes de compartir el código.
