# TaskFlow Architect

Gestión de tareas con reportes por usuario y notificaciones simuladas. La API guarda la tarea y su evento en PostgreSQL en una sola operación. Un worker procesa los eventos de Redis Streams y calcula las métricas sin consultar las tablas de la API.

[Inicio](#inicio) · [Scripts de Linux](#scripts-de-linux) · [Arquitectura](#arquitectura) · [Decisiones](#decisiones-de-diseño) · [Pruebas](#pruebas) · [AWS](docs/aws-production-architecture.md)

## Inicio

Para probar la aplicación, solo necesitás Docker y Docker Compose v2 o posterior. Ejecutá desde la raíz del repositorio:

```bash
docker compose up --build
```

Abrí **[localhost:8080](http://localhost:8080)** cuando el gateway esté listo. No hace falta ejecutar los scripts, crear `.env` ni tener una cuenta de AWS. El contenedor `init-secrets` genera las claves en el primer arranque y termina con código 0.

## Scripts de Linux

Ejecutá los comandos desde la raíz del repositorio con Bash. Elegí según lo que quieras hacer:

| Objetivo | Comando | Qué cambia |
| --- | --- | --- |
| [Preparar una instalación nueva](#preparar-el-entorno-local) | `./scripts/setup.sh init` | Crea `.env` o ajusta sus permisos. |
| [Comprobar la configuración](#preparar-el-entorno-local) | `./scripts/setup.sh validate` | Usa un contenedor temporal para comprobar Nginx y valida Compose. |
| [Simular la instalación en un servidor](#aprovisionamiento-de-un-servidor-linux) | `./scripts/setup.sh provision-host --dry-run` | Muestra las acciones previstas sin aplicarlas. |
| [Instalar en un servidor dedicado](#aprovisionamiento-de-un-servidor-linux) | `sudo ./scripts/setup.sh provision-host` | Modifica el sistema y habilita el servicio de TaskFlow. |
| [Probar la aplicación completa](#pruebas-de-integración) | `bash scripts/integration.sh` | Crea un entorno temporal, ejecuta las pruebas y lo elimina al salir. |

### Preparar el entorno local

[`scripts/setup.sh`](scripts/setup.sh) permite preparar las claves en un archivo `.env` **antes del primer arranque**. Si ya arrancaste con Docker sin `.env`, omití `init`: generar claves distintas de las guardadas en los volúmenes impediría el siguiente arranque.

```bash
./scripts/setup.sh init
./scripts/setup.sh validate
docker compose up --build
```

1. **`init`** es la acción predeterminada si ejecutás `./scripts/setup.sh` sin argumentos. Copia la plantilla [`.env.example`](.env.example) y genera una contraseña para PostgreSQL y una clave JWT. Si `.env` ya existe, conserva su contenido. En ambos casos aplica permisos `0600` (solo el propietario puede leer y escribir). Detecta Docker o Podman y, si está disponible `ss`, avisa si los puertos `8080`, `3000` u `8000` están ocupados.
2. **`validate`** ejecuta `nginx -t` en un contenedor temporal y `docker compose config -q` para verificar la configuración de Compose. Podés usarlo sin ejecutar `init`. Con Docker y Compose disponibles, buscá `test is successful` y `docker-compose.yml valido` en la salida. Si falta alguna herramienta, el script puede omitir la comprobación correspondiente.
3. **`docker compose up --build`** construye las imágenes y arranca la aplicación. Los dos comandos anteriores solo preparan y comprueban el entorno.

## Demo en dos minutos

Con la aplicación en marcha, abrí **[localhost:8080](http://localhost:8080)**.

1. Creá una cuenta con tu correo y una contraseña de al menos ocho caracteres.
2. Creá dos tareas. Asigná prioridad **Crítica** a una y **Media** a la otra.
3. Marcá la primera como completada y pulsá **Disparar / Actualizar Reporte**. Con una cuenta nueva verás una pendiente, una completada y 50 % de completitud. La actualización es asíncrona: si el worker sigue procesando, repetí la consulta.
4. Descargá el CSV o JSON. El tiempo promedio se calcula sobre tareas completadas. Las canceladas no entran en el denominador de la tasa de completitud.
5. Eliminá una tarea y consultá el reporte de nuevo. La tarea sale del recuento; las notificaciones conservan el historial. Otra cuenta empieza con la lista y el reporte vacíos.

| Recurso | Dirección |
| --- | --- |
| Estado de la API | [GET /api/health](http://localhost:8080/api/health) |
| Contrato de tareas y autenticación | [OpenAPI en el repositorio](services/api/openapi.yaml) · [GET /api/openapi.yaml](http://localhost:8080/api/openapi.yaml) |
| Estado del worker | [GET /analytics/health](http://localhost:8080/analytics/health) |
| Reportes y notificaciones | [Documentación interactiva](http://localhost:8080/analytics/docs) |

`docker compose ps` muestra el estado de cada servicio. Para diagnosticar fallos: `docker compose logs --tail 50 api analytics-worker`. `docker compose down` conserva los volúmenes. **Añadir `-v` elimina los datos y secretos locales.**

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
    C->>A: PATCH /api/tasks/{id}/status + JWT
    A->>P: Actualizar versión e insertar evento en outbox
    P-->>A: Operación confirmada
    A-->>C: 200 y tarea actualizada
    Note over A,R: Publicación independiente de la petición HTTP
    A->>P: Bloquear lote de eventos pendientes
    A->>R: XADD task.completed
    alt Redis confirma la escritura
        A->>P: Retirar lote publicado y confirmar
        B->>R: XREADGROUP
        R-->>B: Evento con ID y versión
        B->>S: Guardar evento, tarea y notificación
        B->>R: XACK y XDEL
    else Redis no responde
        A->>P: Deshacer retiro del lote y reintentar
    end
    C->>B: POST /analytics/reports?format=json + JWT
    B->>S: Consultar métricas del usuario
    B-->>C: Reporte y últimas notificaciones
```

### Consistencia y recuperación

- **Transactional Outbox.** [PostgresTaskRepository](services/api/src/infrastructure/database/PostgresTaskRepository.ts) guarda la mutación y el evento en una sentencia SQL. Una versión obsoleta produce `409` y no genera otro evento. El [publicador](services/api/src/infrastructure/messaging/OutboxRelay.ts) procesa lotes de hasta 25 eventos. Si Redis falla, el lote queda pendiente en PostgreSQL. La API puede seguir aceptando cambios y su estado indica `degraded`.
- **Reintentos.** Si un proceso cae entre `XADD` y la confirmación en PostgreSQL, puede publicar dos veces. El [worker](services/analytics-worker/app/worker.py) conserva los identificadores procesados y la versión de cada tarea, también después de eliminarla. Así evita duplicar notificaciones o restaurar una tarea por un evento atrasado.
- **Mensajes pendientes.** `XAUTOCLAIM` recupera entregas sin confirmar tras 60 segundos de inactividad. Al tercer intento, los mensajes con formato inválido pasan a `taskflow:events:dlq`. Los errores transitorios de almacenamiento se reintentan. El healthcheck devuelve `503` si el consumidor deja de ejecutarse.
- **Límite explícito.** Hay un solo grupo de consumo. Tras persistir cada evento, el worker lo confirma y retira del stream. Antes de añadir otro grupo habría que cambiar esa política. Perder Redis después de publicar o perder SQLite requiere reconciliar datos; la outbox no constituye un respaldo histórico.

## Decisiones de diseño

La API separa `domain`, `application`, `infrastructure` y `presentation`. El dominio conoce las reglas de la tarea. Los casos de uso dependen de contratos; las rutas HTTP y los adaptadores concretos quedan fuera.

| Decisión | Por qué se usa |
| --- | --- |
| [Repository](services/api/src/domain/repositories/ITaskRepository.ts) | Expone consultas y una operación atómica para tarea y evento. Permite probar los casos de uso en memoria y comprobar el SQL real en integración. |
| [Factory e inyección de dependencias](services/api/src/infrastructure/container/AppContainerFactory.ts) | Elige implementaciones y ensambla los casos de uso por constructor. Las rutas no crean conexiones ni conocen el mecanismo de publicación. |
| [Strategy para SLA](services/api/src/application/strategies/SlaPolicyStrategy.ts) | Las políticas actuales comparten el cálculo y cambian el plazo y el canal. El resolvedor admite sustituir una política completa. Crítica: 4 h; alta: 24 h; media: 72 h; baja: 168 h. |
| [Exportadores](services/analytics-worker/app/exporters.py) | El mismo reporte genera JSON o CSV. El formateo conserva los ceros y distingue una métrica sin muestras. |

**SOLID en el código.** `Task` valida cambios de estado y propiedad; `UpdateTask` coordina la operación y el repositorio persiste (responsabilidad única). El test de la política crítica sustituye la estrategia sin modificar el caso de uso (abierto/cerrado). Los repositorios comparten el contrato de escritura y rechazan versiones obsoletas (sustitución). Contratos separados para tokens, contraseñas y almacenamiento evitan dependencias innecesarias (segregación e inversión).

## Configuración, Linux y seguridad

- Solo se publican puertos en `127.0.0.1`: Nginx `8080`, API `3000` y worker `8000`. Usá el gateway para aplicar sus límites por IP. Los accesos directos sirven para depuración. Los puertos se pueden cambiar en [`.env.example`](.env.example) copiándolo a `.env`.
- `init-secrets` genera dos valores aleatorios independientes de 32 bytes. Los archivos quedan en volúmenes separados y se montan en solo lectura en sus consumidores. El worker no recibe la contraseña de PostgreSQL. También se pueden definir `POSTGRES_PASSWORD` y `JWT_SECRET` **antes del primer arranque**; cambiar un valor persistido requiere una rotación coordinada.
- **Actualización desde una versión anterior:** si ya existe `pg_data`, configurá la contraseña vigente de PostgreSQL antes del primer inicio con la nueva versión. Generar otra clave no modifica una base ya inicializada. Conservá los volúmenes y hacé una copia antes de migrar. Un nuevo secreto JWT invalida las sesiones anteriores.
- La API valida entradas con Zod y almacena contraseñas con bcrypt. La API y el worker validan JWT `HS256` y usan `sub` para limitar las consultas por usuario. El token dura 8 horas por defecto y el cliente lo conserva en `localStorage`.
- [Nginx](infra/nginx/nginx.conf) limita autenticación a 15 peticiones/minuto por IP y tráfico general a 30/segundo, con ráfagas configuradas. Los tres servicios de aplicación se ejecutan sin privilegios de root.

### Aprovisionamiento de un servidor Linux

El modo `provision-host` de [`scripts/setup.sh`](scripts/setup.sh) prepara un servidor Linux dedicado. Requiere Docker, Docker Compose, systemd y logrotate ya instalados. Para revisar las acciones sin permisos de administrador ni cambios en el sistema, ejecutá:

```bash
./scripts/setup.sh provision-host --dry-run
```

La simulación muestra las acciones con el prefijo `[DRY-RUN]`. Al ejecutar el modo real con `sudo`, el script:

1. Crea el grupo y el usuario de sistema `taskflow` si faltan. El usuario nuevo no tiene acceso a una consola interactiva.
2. Instala Compose, los servicios, los scripts y Nginx en `/opt/taskflow`. El directorio pertenece a `root:taskflow` y tiene permisos `0750`. Copia el `.env` de origen solo si existe y el destino aún no tiene uno.
3. Crea `/var/log/taskflow` y configura logrotate para rotar a diario los archivos `*.log` de ese directorio, comprimirlos y conservar 14 rotaciones. Los logs de los contenedores se consultan con `docker compose logs` desde `/opt/taskflow`.
4. Instala y habilita `taskflow.service` para los próximos arranques. La unidad ejecuta Compose en `/opt/taskflow` al iniciar o detener el servicio.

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

1. Crea un proyecto Compose con nombre único `taskflow-test-…`, puertos dinámicos y volúmenes propios. Ignora el `.env` local y reduce a un segundo el tiempo de espera para recuperar mensajes pendientes.
2. Construye las imágenes, arranca los contenedores y espera hasta 180 segundos a que los servicios estén listos. Después detecta el puerto del gateway y ejecuta [tres pruebas de Playwright](services/web/tests/stack.spec.ts).
3. Comprueba el registro, la recuperación ante un error de formulario, la gestión de tareas, la descarga del CSV y el aislamiento entre sesiones. **Detiene Redis y el worker del entorno de prueba** para verificar que se recuperan los eventos pendientes. También comprueba la cola de mensajes inválidos y la persistencia al recrear contenedores.
4. Al salir, incluso si falla una prueba, elimina los contenedores, las redes y los volúmenes del proyecto temporal. Los datos del entorno de desarrollo se conservan.

**Resultado esperado:** Playwright muestra `3 passed`. Si falla, el script devuelve un código distinto de cero y muestra las últimas 25 líneas de logs de la API, el worker y el gateway antes de limpiar el entorno.

## Producción en AWS

![Arquitectura de TaskFlow en AWS: el ALB dirige el tráfico a tres servicios en ECS Fargate. La API guarda las tareas en RDS y publica eventos en ElastiCache. El worker mantiene la vista analítica en EFS y archiva los reportes en S3.](docs/diagrams/aws-architecture.svg)

[Ampliar el diagrama](docs/diagrams/aws-architecture.svg) · [Editar en draw.io](docs/diagrams/aws-architecture.drawio) · [Guía de despliegue](docs/aws-production-architecture.md)

La propuesta de producción usa dos zonas de disponibilidad y los valores predeterminados de [Terraform](infra/terraform/). El entorno local no necesita recursos de AWS.

## Qué mejoraría con una semana más

1. **Recuperación ante pérdida de datos:** reconstruir la vista desde una instantánea versionada y probar restauraciones. Medir la antigüedad de la outbox y alertar por mensajes en la DLQ.
2. **Escalado:** migrar SQLite a un almacén administrado del worker y paginar las consultas. Hoy hay un único escritor y el reporte carga todas las tareas del usuario.
3. **Sesiones:** reducir la vida del token de acceso, incorporar renovación con rotación y revocación, y revisar la protección frente a XSS y CSRF.
4. **Operación:** automatizar despliegues con OIDC, separar las migraciones del arranque de la API y ensayar una reversión en staging.
