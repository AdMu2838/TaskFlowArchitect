# TaskFlow en AWS

Propuesta de producción definida en [Terraform](../infra/terraform/). El entorno local funciona sin AWS. Desplegar esta infraestructura genera costes, incluidos NAT, balanceador, cómputo y almacenamiento.

```mermaid
flowchart TB
    Internet[Cliente HTTPS] --> ALB
    subgraph VPC["VPC en dos zonas de disponibilidad"]
        subgraph Public["Subredes públicas"]
            ALB[ALB con certificado ACM]
            NAT[NAT Gateway]
        end
        subgraph App["Subredes privadas · ECS Fargate"]
            Web[Web × 2]
            API[API × 2]
            Worker[Worker × 1]
        end
        subgraph Data["Subredes privadas de datos"]
            PG[(RDS PostgreSQL 16)]
            Bus[(ElastiCache Redis 7)]
            FS[(EFS · SQLite)]
        end
    end
    ALB -->|"/"| Web
    ALB -->|"/api/*"| API
    ALB -->|"/analytics/*"| Worker
    API -->|"SQL con TLS · 5432"| PG
    API -->|"XADD con TLS"| Bus
    Worker -->|"XREADGROUP y XACK con TLS"| Bus
    Worker -->|"Punto de acceso · 2049"| FS
    Worker -->|"PutObject: reports/*"| S3[(S3 privado)]
    Secrets[Secrets Manager] -.-> API
    Secrets -.-> Worker
    App --> NAT
    App -.-> Logs[CloudWatch]
```

## Decisiones y límites

- **Entrada.** El ALB redirige HTTP a HTTPS y enruta por ruta. Las tareas no tienen IP pública y solo admiten conexiones de entrada desde el grupo de seguridad del ALB. El ALB sustituye al gateway local; para replicar sus límites por IP se necesitaría una regla de AWS WAF.
- **API.** Dos tareas comparten RDS. Sus publicadores bloquean los lotes de la outbox durante la entrega. Solo el grupo de la API llega al puerto 5432. La imagen `aws` contiene las autoridades de certificación de RDS para verificar el servidor. Hay cifrado en reposo, siete días de copias de seguridad y Multi-AZ en `prod`.
- **Redis.** La API y el worker acceden por TLS a ElastiCache. `noeviction` evita descartar mensajes por presión de memoria. Producción tiene dos nodos con failover; staging tiene uno. La replicación no sustituye una estrategia de reconstrucción ante pérdidas.
- **Persistencia analítica.** EFS cifrado conserva `/data/analytics.sqlite3` cuando se reemplaza la tarea. El punto de acceso usa UID/GID `10001`. ECS detiene la versión anterior antes de arrancar la nueva: habrá una pausa en los reportes. SQLite sobre un sistema de archivos de red exige comprobar el bloqueo y la durabilidad bajo fallos. Para alta disponibilidad migraría la vista a una base administrada antes de añadir réplicas.
- **Archivo.** Con `REPORTS_S3_BUCKET`, `POST /analytics/reports` escribe el JSON o CSV en `reports/<usuario>/<uuid>.<formato>` y responde `503` si falla el archivo. `GET` solo consulta. El bucket privado cifra los objetos y los elimina tras 90 días.
- **IAM.** El rol de ejecución descarga imágenes, emite logs y lee los dos secretos. ECS entrega `DATABASE_URL` solo a la API y `JWT_SECRET` a la API y al worker. Los roles de aplicación de la web y la API no acceden a otras API de AWS. El worker solo puede montar y escribir en su punto de acceso EFS y ejecutar `s3:PutObject` en `reports/*`. Los secretos generados también aparecen en el estado de Terraform: usá un backend remoto cifrado y de acceso restringido.
- **Operación.** CloudWatch conserva logs 30 días. Hay Container Insights y una alarma si los destinos del ALB superan diez respuestas 5xx por minuto durante dos minutos. Queda conectar una acción de aviso. Un solo NAT reduce costes y constituye un punto de fallo compartido.

## Comprobación local sin desplegar

Desde la raíz, con Terraform 1.7 o posterior:

```bash
terraform -chdir=infra/terraform fmt -check
terraform -chdir=infra/terraform init -backend=false -input=false
terraform -chdir=infra/terraform validate
```

Esto valida la configuración y los proveedores. La disponibilidad regional de recursos, los permisos y la conectividad se comprueban en una cuenta de staging.

## Procedimiento de despliegue

1. Preparar una cuenta de staging, un backend de estado remoto con bloqueo, tres repositorios ECR y un certificado ACM emitido en la región del balanceador. Los repositorios, el certificado, el backend remoto y el DNS son prerrequisitos externos.
2. Autenticarse en ECR con un rol temporal. Definir `API_IMAGE`, `WORKER_IMAGE` y `WEB_IMAGE` como URI completas de ECR con una etiqueta inmutable, por ejemplo el SHA del commit, y `CERTIFICATE_ARN` como ARN del certificado.

   ```bash
   docker build --target aws -t "$API_IMAGE" services/api
   docker build --target aws -t "$WORKER_IMAGE" services/analytics-worker
   docker build -t "$WEB_IMAGE" services/web
   docker push "$API_IMAGE"
   docker push "$WORKER_IMAGE"
   docker push "$WEB_IMAGE"
   ```

3. Configurar el backend antes de generar estado. Con credenciales temporales y la región adecuada, pasar las entradas requeridas y revisar el plan:

   ```bash
   export TF_VAR_environment=staging
   export TF_VAR_certificate_arn="$CERTIFICATE_ARN"
   export TF_VAR_api_image="$API_IMAGE"
   export TF_VAR_worker_image="$WORKER_IMAGE"
   export TF_VAR_web_image="$WEB_IMAGE"
   terraform -chdir=infra/terraform init -reconfigure
   terraform -chdir=infra/terraform plan
   ```

4. Tras aprobar los costes y permisos, aplicar con `terraform -chdir=infra/terraform apply`. Crear el alias DNS del dominio del certificado hacia `alb_dns_name`. Verificar el redireccionamiento HTTPS, ambos healthchecks, el flujo de tareas, la persistencia del reporte al reemplazar el worker y la aparición de un objeto en S3 al generar un reporte.
5. Para producción, usar estado separado, `TF_VAR_environment=prod` y las mismas imágenes verificadas. La protección contra eliminación de RDS y la instantánea final requieren planificación al retirar el entorno.
