# TaskFlow Architect

TaskFlow Architect es una aplicación de gestión de tareas con tablero Kanban, prioridades, plazos automáticos, reportes exportables y notificaciones simuladas.

La API guarda cada cambio y su evento juntos en PostgreSQL mediante **Transactional Outbox**. Un worker consume los eventos de Redis Streams y calcula las métricas en SQLite sin consultar las tablas de la API.

[![TaskFlow CI](https://github.com/AdMu2838/TaskFlowArchitect/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AdMu2838/TaskFlowArchitect/actions/workflows/ci.yml)
![React](https://img.shields.io/badge/React-web-087ea4)
![Node.js](https://img.shields.io/badge/Node.js-API-417e38)
![FastAPI](https://img.shields.io/badge/FastAPI-worker-007f70)

[Inicio rápido](#inicio-rápido) · [Demo](#demo-en-dos-minutos) · [Arquitectura](#arquitectura) · [Decisiones](#decisiones-de-diseño) · [Consistencia](#consistencia-y-recuperación) · [Configuración](#configuración-linux-y-seguridad) · [Scripts de Linux](#scripts-de-linux) · [Pruebas](#pruebas) · [AWS](#producción-en-aws) · [Problemas frecuentes](#problemas-frecuentes) · [Mejoras futuras](#qué-mejoraría-con-una-semana-más)

![Tablero Kanban con tareas de ejemplo pendientes, en progreso, completadas y canceladas](docs/screenshots/tablero.png)

<a id="inicio"></a>

## Inicio rápido

Para probar la aplicación, solo necesitás Docker y Docker Compose v2 o posterior. Ejecutá desde la raíz del repositorio:

```bash
docker compose up --build
```

Abrí **[localhost:8080](http://localhost:8080)** cuando el gateway esté listo. No hace falta ejecutar los scripts, crear `.env` ni tener una cuenta de AWS. El contenedor `init-secrets` genera las claves en el primer arranque y termina con código 0.

Para detener la aplicación conservando los datos, ejecutá `docker compose down`. **Añadir `-v` elimina los datos y secretos locales.**

## Demo en dos minutos

Con la aplicación en marcha, abrí **[localhost:8080](http://localhost:8080)**.

1. Creá una cuenta con tu nombre, correo y una contraseña de al menos ocho caracteres y hasta 72 bytes UTF-8.
2. En **Tablero**, pulsá **Nueva tarea** o la tecla `N`. Creá dos tareas: una **Crítica** y otra **Media**. Podés guardar con `Ctrl + Enter` o `⌘ + Enter`. Para editar, seleccioná el título de la tarjeta. Si cambiás la prioridad, el plazo se recalcula desde la creación original.
3. Arrastrá la primera tarea a **Completadas** o elegí **Completar** en el menú de la tarjeta. Abrí **Analítica**. Con una cuenta nueva verás una pendiente, una completada y 50 % de progreso. La actualización es asíncrona: si todavía falta el último cambio, pulsá **Actualizar**.
4. En **Exportar**, elegí CSV o JSON. El tiempo promedio se calcula sobre tareas completadas. Las canceladas no entran en el denominador del progreso.
5. Volvé al tablero y eliminá una tarea desde su menú. La tarea sale del recuento y la actividad reciente conserva el historial. Si cancelás una tarea, expandí **Canceladas** para ver su tarjeta; ya no se puede reabrir ni editar.

![Panel de Analítica con métricas por estado, progreso, actividad reciente y menú de exportación](docs/screenshots/analitica.png)

| Recurso | Dirección |
| --- | --- |
| Estado de la API | [GET /api/health](http://localhost:8080/api/health) |
| Contrato de tareas y autenticación | [OpenAPI en el repositorio](services/api/openapi.yaml) · [GET /api/openapi.yaml](http://localhost:8080/api/openapi.yaml) |
| Estado del worker | [GET /analytics/health](http://localhost:8080/analytics/health) |
| Reportes y notificaciones | [Documentación interactiva](http://localhost:8080/analytics/docs) |

## Arquitectura

![Nginx dirige el tráfico a React, a la API de tareas y al worker de reportes. La API escribe en PostgreSQL y publica en Redis Streams. El worker actualiza SQLite.](docs/diagrams/architecture.svg)

[Ampliar el diagrama](docs/diagrams/architecture.svg) · [Editar en draw.io](docs/diagrams/architecture.drawio)

| Servicio | Responsabilidad |
| --- | --- |
| A · Node.js, TypeScript y Express | Registro, login, JWT, CRUD, validación de propiedad, plazos y publicación de eventos. |
| B · Python y FastAPI | Procesar eventos, guardar la vista analítica en SQLite, simular notificaciones de creación y finalización, exportar JSON y CSV. |
| C · React y TypeScript | Mostrar tareas, filtros, errores y reportes. Al cerrar sesión cancela solicitudes y temporizadores y descarta el estado de la cuenta. |

Nginx enruta `/`, `/api/*` y `/analytics/*` por `edge_net`. La API y el worker también se conectan a `data_net`, la red interna de PostgreSQL y Redis. SQLite reside en el volumen `analytics_data` del worker. Las flechas discontinuas indican eventos.

### Qué ocurre al completar una tarea

```mermaid
sequenceDiagram
    actor U as Usuario
    participant C as Cliente web
    participant A as API
    participant P as PostgreSQL
    participant R as Redis Streams
    participant B as Worker
    participant S as SQLite
    U->>C: Completar tarea
    C->>A: PATCH /api/tasks/{id}/status + JWT + X-Task-Version
    A->>P: Actualizar versión e insertar evento en outbox
    P-->>A: Operación confirmada
    A-->>C: 200 y tarea actualizada
    Note over A,R: Publicación independiente de la petición HTTP
    A->>P: Consultar lote pendiente desde la sesión líder
    A->>R: XADD task.completed
    alt Redis confirma la escritura
        A->>P: Retirar lote publicado
        B->>R: XREADGROUP
        R-->>B: Evento con ID y versión
        B->>S: Guardar evento, tarea y notificación
        B->>R: XACK y XDEL
    else Redis no responde
        A->>P: Conservar el lote para reintentar
    end
    C->>B: GET /analytics/summary + JWT
    B->>S: Consultar métricas del usuario
    B-->>C: Reporte y últimas notificaciones
```

## Estructura del proyecto

```text
services/
├── api/                Autenticación, tareas y publicación de eventos
├── analytics-worker/   Consumo de eventos, reportes y notificaciones
└── web/                Tablero, Analítica y pruebas de navegador
infra/
├── nginx/              Configuración del gateway local
└── terraform/          Infraestructura de producción en AWS
scripts/                Secretos locales, aprovisionamiento y pruebas de integración
docs/                   Diagramas, capturas y guía de AWS
docker-compose.yml       Entorno local
```

## Decisiones de diseño

La API separa `domain`, `application`, `infrastructure` y `presentation`. El dominio conoce las reglas de la tarea. Los casos de uso dependen de contratos; las rutas HTTP y los adaptadores concretos quedan fuera.

| Decisión | Por qué se usa |
| --- | --- |
| [Repository](services/api/src/domain/repositories/ITaskRepository.ts) | Expone consultas y una operación atómica para tarea y evento. Permite probar los casos de uso en memoria y comprobar el SQL real en integración. |
| [Factory e inyección de dependencias](services/api/src/infrastructure/container/AppContainerFactory.ts) | Elige implementaciones y ensambla los casos de uso por constructor. Las rutas no crean conexiones ni conocen el mecanismo de publicación. |
| [Strategy para SLA](services/api/src/application/strategies/SlaPolicyStrategy.ts) | Las políticas actuales comparten el cálculo y cambian el plazo y el canal. El resolvedor admite sustituir una política completa. Crítica: 4 h; alta: 24 h; media: 72 h; baja: 168 h. |
| [Exportadores](services/analytics-worker/app/exporters.py) | El mismo reporte genera JSON o CSV. El formateo conserva los ceros y distingue una métrica sin muestras. |

**SOLID en el código.** `Task` valida cambios de estado y propiedad; `UpdateTask` coordina la operación y el repositorio persiste (responsabilidad única). El test de la política crítica sustituye la estrategia sin modificar el caso de uso (abierto/cerrado). Los repositorios comparten el contrato de escritura y rechazan versiones obsoletas (sustitución). Contratos separados para tokens, contraseñas y almacenamiento evitan dependencias innecesarias (segregación e inversión).

## Consistencia y recuperación

### Contrato y reintentos de escritura

- **Listado.** `GET /api/tasks` trae hasta 50 tareas ordenadas por fecha e ID descendentes. Pasá `nextCursor` como parámetro `cursor` con los mismos filtros hasta recibir `null`. Cada columna tiene su propio **Cargar más** y muestra `+` en el recuento si quedan páginas. La búsqueda (`/`) recorre las páginas restantes de los estados seleccionados y compara el título y la descripción.
- **Edición, cambio de estado y borrado.** Enviá `X-Task-Version` con la versión leída. Si falta, recibís `400`; ante un `409`, refrescá la tarea y revisá los cambios antes de reintentar. El editor muestra la última versión y conserva los campos que modificaste.
- **Creación.** `POST /api/tasks` admite un `requestId` UUID por acción. La web lo reutiliza al reenviar el mismo formulario tras un error. Sin ese campo, cada envío crea una tarea. PostgreSQL conserva la clave por usuario incluso después del borrado. Si la tarea ya no existe o su contenido cambió, el reintento devuelve `409`.

### Publicación y réplicas

- **Transactional Outbox.** [PostgresTaskRepository](services/api/src/infrastructure/database/PostgresTaskRepository.ts) guarda el cambio y el evento en una sentencia SQL. Una versión obsoleta no genera eventos. El [publicador](services/api/src/infrastructure/messaging/OutboxRelay.ts) procesa lotes de hasta 25 eventos. Si Redis falla, el lote queda pendiente en PostgreSQL; la API puede seguir aceptando cambios y su estado indica `degraded`.
- **Coordinación.** La API aplica los archivos SQL en orden y registra cada uno en `schema_migrations` dentro de la misma transacción. Agregá migraciones con nombres nuevos. Un bloqueo de PostgreSQL coordina el arranque; otro elige una sesión para publicar eventos. Las otras réplicas intentan tomar el relevo cada dos segundos.

### Consumo y reportes

- **Duplicados y mensajes antiguos.** Una caída entre `XADD` y la confirmación en PostgreSQL puede duplicar la publicación. El [worker](services/analytics-worker/app/worker.py) conserva la versión más reciente por tarea, incluso después del borrado. Solo registra identificadores individuales para mensajes antiguos sin versión. Un borrado antiguo deja una marca que impide restaurar la tarea con otro mensaje antiguo.
- **Entregas pendientes.** `XAUTOCLAIM` recupera entregas sin confirmar tras 60 segundos de inactividad. Al tercer intento, los mensajes con formato inválido pasan a `taskflow:events:dlq`. El consumidor reintenta fallos temporales al recuperar el grupo y se detiene ante un fallo fatal para que el supervisor lo reinicie.
- **Reportes.** `GET /analytics/summary` consulta las métricas en SQLite y las últimas 15 notificaciones. `GET /analytics/reports` descarga el detalle. **Actualizar** usa `POST /analytics/reports?summary_only=true`: devuelve el resumen y, si hay un bucket configurado, guarda el informe completo.
- **Límites de recuperación.** Hay un solo grupo de consumo. Tras persistir el evento, el worker lo confirma y lo retira del stream. Añadir otro grupo requiere cambiar esa política. Perder Redis después de publicar o perder SQLite requiere reconciliar datos; la outbox no es un respaldo histórico.

## Configuración, Linux y seguridad

- Solo se publican puertos en `127.0.0.1`: Nginx `8080`, API `3000` y worker `8000`. Usá el gateway para aplicar sus límites por IP. Los accesos directos sirven para depuración. Los puertos se pueden cambiar en [`.env.example`](.env.example) copiándolo a `.env`.
- `init-secrets` genera dos valores aleatorios independientes de 32 bytes. Los archivos quedan en volúmenes separados y se montan en solo lectura en sus consumidores. El worker no recibe la contraseña de PostgreSQL. También se pueden definir `POSTGRES_PASSWORD` y `JWT_SECRET` **antes del primer arranque**; cambiar un valor persistido requiere una rotación coordinada.
- **Actualización desde una versión anterior:** si ya existe `pg_data`, configurá la contraseña vigente de PostgreSQL antes del primer inicio con la nueva versión. Generar otra clave no modifica una base ya inicializada. Conservá los volúmenes y hacé una copia antes de migrar. Un nuevo secreto JWT invalida las sesiones anteriores.
- **Migración a v2:** antes de actualizar, pausá las escrituras, dejá que se vacíen la outbox y las entregas pendientes de Redis, y respaldá PostgreSQL y SQLite. Actualizá primero el worker, después todas las API y finalmente la web. Recargá las pestañas antiguas: el contrato de escritura cambió. Revisá las cuentas creadas con la versión anterior: bcrypt no permite identificar por el hash qué claves superaban los 72 bytes. Avisá a los usuarios y coordiná el restablecimiento de esas claves por un canal verificado antes del cambio. No hay recuperación automática de contraseñas.
- La API valida entradas con Zod y almacena contraseñas con bcrypt. La API y el worker validan JWT `HS256` y usan `sub` para limitar las consultas por usuario. `JWT_EXPIRES_IN` acepta un entero positivo de hasta seis cifras y unidad `s`, `m`, `h` o `d` (por defecto `8h`). La web conserva la sesión en `localStorage` y cierra las demás pestañas del mismo origen al salir o cambiar de cuenta. Un token copiado sigue vigente hasta su vencimiento.
- [Nginx](infra/nginx/nginx.conf) limita autenticación a 15 peticiones/minuto por IP y tráfico general a 30/segundo, con ráfagas configuradas. Los tres servicios de aplicación se ejecutan sin privilegios de root.

## Scripts de Linux

Ejecutá los comandos desde la raíz del repositorio con Bash:

| Objetivo | Comando | Qué cambia |
| --- | --- | --- |
| [Preparar una instalación nueva](#preparar-el-entorno-local) | `./scripts/setup.sh init` | Crea `.env` o ajusta sus permisos. |
| [Comprobar la configuración](#preparar-el-entorno-local) | `./scripts/setup.sh validate` | Usa un contenedor temporal para comprobar Nginx y valida Compose. |
| [Simular la instalación en un servidor](#aprovisionamiento-de-un-servidor-linux) | `./scripts/setup.sh provision-host --dry-run` | Muestra las acciones previstas sin aplicarlas. |
| [Instalar en un servidor dedicado](#aprovisionamiento-de-un-servidor-linux) | `sudo ./scripts/setup.sh provision-host` | Modifica el sistema y habilita el servicio de TaskFlow. |
| [Probar la aplicación completa](#pruebas-de-integración) | `bash scripts/integration.sh` | Crea un entorno temporal, ejecuta las pruebas y lo elimina al salir. |

### Preparar el entorno local

Usá `init` si querés guardar las claves en `.env` **antes del primer arranque**. Si ya arrancaste sin `.env`, omití `init` para conservar los secretos de los volúmenes.

```bash
./scripts/setup.sh init
./scripts/setup.sh validate
docker compose up --build
```

1. **`init`** es la acción predeterminada de [`scripts/setup.sh`](scripts/setup.sh). Si falta `.env`, copia [`.env.example`](.env.example) y genera la contraseña de PostgreSQL y la clave JWT. Si `.env` ya existe, conserva su contenido. En ambos casos aplica permisos `0600`, detecta Docker o Podman y, si dispone de `ss`, avisa si los puertos `8080`, `3000` u `8000` están ocupados.
2. **`validate`** puede ejecutarse por separado. Con Docker y Compose disponibles, buscá `test is successful` y `docker-compose.yml valido` en la salida. Si falta alguna herramienta, puede omitir la comprobación correspondiente.
3. **`docker compose up --build`** construye las imágenes y arranca la aplicación.

### Aprovisionamiento de un servidor Linux

El modo `provision-host` de [`scripts/setup.sh`](scripts/setup.sh) prepara un servidor Linux dedicado. Requiere Docker, Docker Compose y systemd ya instalados. Para revisar las acciones sin permisos de administrador ni cambios en el sistema, ejecutá:

```bash
./scripts/setup.sh provision-host --dry-run
```

La simulación muestra las acciones con el prefijo `[DRY-RUN]`. Al ejecutar el modo real con `sudo`, el script:

1. Crea el grupo y el usuario de sistema `taskflow` si faltan. El usuario nuevo no tiene acceso a una consola interactiva.
2. Instala Compose, los servicios, los scripts y Nginx en `/opt/taskflow`. El directorio pertenece a `root:taskflow` y tiene permisos `0750`. Copia el `.env` de origen solo si existe y el destino aún no tiene uno.
3. Instala y habilita `taskflow.service` para los próximos arranques. La unidad ejecuta Compose en `/opt/taskflow` al iniciar o detener el servicio.

Compose configura el controlador `local` de Docker con hasta cinco archivos de 10 MB por contenedor. Consultá los registros con `docker compose logs` desde `/opt/taskflow`. Los contenedores existentes toman el cambio al recrearse.

Para aplicar los cambios, iniciar el servicio por primera vez y comprobar su estado:

```bash
sudo ./scripts/setup.sh provision-host
sudo systemctl start taskflow
sudo systemctl status taskflow
```

## Pruebas

El [workflow de GitHub Actions](.github/workflows/ci.yml) comprueba tipos, pruebas, contrato OpenAPI, Nginx, Compose, navegador, imagen AWS y Terraform. No despliega recursos.

Para ejecutar las pruebas de desarrollo desde la raíz, usá Node.js 22 y Python 3.12:

```bash
npm --prefix services/api ci
npm --prefix services/api run typecheck
npm --prefix services/api test

cd services/analytics-worker
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
.venv/bin/python -m pytest -q
cd ../..

npm --prefix services/web ci
npm --prefix services/web run typecheck
```

### Pruebas de integración

[`scripts/integration.sh`](scripts/integration.sh) prueba los tres servicios juntos en Linux. Necesitás Bash, Docker con Compose, Node.js 22, npm y Chromium. El script arranca su propia instancia de TaskFlow. Para ejecutarlo desde cero:

```bash
cd services/web
npm ci
npx playwright install --with-deps chromium
cd ../..
bash scripts/integration.sh
```

Si ya tenés Chromium y las dependencias de `services/web` instaladas, podés ejecutar directamente `CHROMIUM_PATH=/usr/bin/chromium bash scripts/integration.sh`. Ajustá la ruta al ejecutable de tu equipo.

**Qué ocurre durante la ejecución:**

1. Crea un proyecto Compose con nombre único `taskflow-test-…`, dos réplicas de la API, puertos dinámicos y volúmenes propios. Ignora el `.env` local y reduce a un segundo el tiempo de espera para recuperar mensajes pendientes.
2. Construye las imágenes, arranca los contenedores y espera hasta 180 segundos a que los servicios estén listos. Después detecta el puerto del gateway y ejecuta [las pruebas de Playwright](services/web/tests/stack.spec.ts).
3. Comprueba el registro, reintentos tras perder una respuesta, filtros, archivos, descargas, cierre entre pestañas y escrituras concurrentes sobre PostgreSQL. **Detiene Redis y el worker del entorno de prueba** para verificar que se recuperan los eventos pendientes. También comprueba la cola de mensajes inválidos y la persistencia al recrear contenedores.
4. Al salir, incluso si falla una prueba, elimina los contenedores, las redes y los volúmenes del proyecto temporal. Los datos del entorno de desarrollo se conservan.

**Resultado esperado:** todas las pruebas pasan y el script termina con código `0`. Si falla, el script devuelve un código distinto de cero y muestra las últimas 25 líneas de logs de la API, el worker y el gateway antes de limpiar el entorno.

## Producción en AWS

![Arquitectura de TaskFlow en AWS: el ALB dirige el tráfico a tres servicios en ECS Fargate. La API guarda las tareas en RDS y publica eventos en ElastiCache. El worker mantiene la vista analítica en EFS y archiva los reportes en S3.](docs/diagrams/aws-architecture.svg)

[Ampliar el diagrama](docs/diagrams/aws-architecture.svg) · [Editar en draw.io](docs/diagrams/aws-architecture.drawio) · [Guía de despliegue](docs/aws-production-architecture.md)

La propuesta de producción usa dos zonas de disponibilidad y los valores predeterminados de [Terraform](infra/terraform/). El entorno local no necesita recursos de AWS.

## Problemas frecuentes

| Síntoma | Qué revisar |
| --- | --- |
| Un puerto ya está ocupado | Ajustá `GATEWAY_PORT`, `API_PORT` o `ANALYTICS_PORT` en `.env` según [`.env.example`](.env.example). Si cambiás `GATEWAY_PORT`, abrí la web en ese nuevo puerto. |
| `init-secrets` dice que un valor no coincide con el volumen | Si el entorno se creó con secretos automáticos, dejá vacío el valor que agregaste en `.env` y quitá cualquier valor de reemplazo exportado en la terminal. Si configuraste secretos al instalar, restablecé los valores originales. Conservá los volúmenes. |
| Analítica todavía no refleja un cambio del tablero | El worker procesa eventos de forma asíncrona. Esperá unos segundos y pulsá **Actualizar**. Si sigue sin aparecer, revisá [el estado de la API y del worker](#demo-en-dos-minutos) y sus logs. |
| La web no responde | Ejecutá `docker compose ps -a` y `docker compose logs --tail 50 gateway api analytics-worker`. Que `init-secrets` termine con código `0` es normal. |

## Qué mejoraría con una semana más

1. **Recuperación ante pérdida de datos:** reconstruir la vista desde una instantánea versionada y probar restauraciones. Medir la antigüedad de la outbox y alertar por mensajes en la DLQ.
2. **Escalado:** migrar SQLite a un almacén administrado del worker y generar las exportaciones por partes. Hoy hay un único escritor y el informe detallado carga todas las tareas del usuario.
3. **Sesiones:** reducir la vida del token de acceso, incorporar renovación con rotación y revocación, y revisar la protección frente a XSS y CSRF.
4. **Operación:** automatizar despliegues con OIDC, separar las migraciones del arranque de la API y ensayar una reversión en staging.
