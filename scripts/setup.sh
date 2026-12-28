#!/usr/bin/env bash
# TaskFlow Architect — Script de aprovisionamiento, permisos Linux y operacion local.
# Modos:
#   ./scripts/setup.sh init                       Genera .env seguro (chmod 600) y verifica puertos/dependencias.
#   ./scripts/setup.sh provision-host [--dry-run] Hardening Linux (usuario de sistema, permisos, logrotate, systemd).
#   ./scripts/setup.sh validate                   Valida sintaxis de nginx.conf y docker-compose.yml.

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${PROJECT_ROOT}/.env"
ENV_EXAMPLE="${PROJECT_ROOT}/.env.example"
APP_USER="taskflow"
APP_GROUP="taskflow"
INSTALL_DIR="/opt/taskflow"
LOG_DIR="/var/log/taskflow"

log_info()  { printf '[INFO]  %s\n' "$*"; }
log_warn()  { printf '[WARN]  %s\n' "$*" >&2; }
log_error() { printf '[ERROR] %s\n' "$*" >&2; }

generate_random_hex() {
    local bytes="${1:-32}"
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -hex "${bytes}"
    else
        head -c "${bytes}" /dev/urandom | od -An -tx1 | tr -d ' \n'
    fi
}

check_port_free() {
    local port="$1"
    if command -v ss >/dev/null 2>&1; then
        if ss -tuln | awk '{print $5}' | grep -Eq "(^|:)${port}$"; then
            log_warn "El puerto TCP ${port} ya esta en uso en el host."
            return 0
        fi
    fi
}

cmd_init() {
    log_info "Inicializando entorno local en ${PROJECT_ROOT}"

    if [[ ! -f "${ENV_EXAMPLE}" ]]; then
        log_error "No se encontro ${ENV_EXAMPLE}"
        exit 1
    fi

    if [[ -f "${ENV_FILE}" ]]; then
        chmod 600 "${ENV_FILE}"
        log_info "Archivo .env existente detectado; permisos ajustados a 600."
    else
        local pg_pwd jwt_sec
        pg_pwd="$(generate_random_hex 18)"
        jwt_sec="$(generate_random_hex 32)"

        umask 077
        sed \
            -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${pg_pwd}|" \
            -e "s|^JWT_SECRET=.*|JWT_SECRET=${jwt_sec}|" \
            "${ENV_EXAMPLE}" > "${ENV_FILE}"
        chmod 600 "${ENV_FILE}"
        log_info "Archivo .env generado con secretos aleatorios y permisos 600 (solo propietario)."
    fi

    check_port_free 8080
    check_port_free 3000
    check_port_free 8000

    if command -v docker >/dev/null 2>&1; then
        log_info "Runtime detectado: $(docker --version)"
    elif command -v podman >/dev/null 2>&1; then
        log_info "Runtime detectado: $(podman --version)"
    else
        log_warn "No se detecto docker ni podman en PATH."
    fi

    log_info "Listo. Ejecuta: docker compose up --build"
}

run_or_echo() {
    local dry_run="$1"
    shift
    if [[ "${dry_run}" == "true" ]]; then
        printf '[DRY-RUN] %s\n' "$*"
    else
        "$@"
    fi
}

cmd_provision_host() {
    local dry_run="false"
    if [[ "${1:-}" == "--dry-run" ]]; then
        dry_run="true"
        log_info "Ejecutando provision-host en modo simulacion (--dry-run)"
    elif [[ "${EUID}" -ne 0 ]]; then
        log_error "provision-host requiere privilegios root (sudo) o usar --dry-run."
        exit 1
    fi

    # 1. Usuario y grupo de sistema sin shell interactiva (principio de minimo privilegio)
    if ! getent group "${APP_GROUP}" >/dev/null 2>&1; then
        run_or_echo "${dry_run}" groupadd --system "${APP_GROUP}"
    fi
    if ! id -u "${APP_USER}" >/dev/null 2>&1; then
        run_or_echo "${dry_run}" useradd --system \
            --gid "${APP_GROUP}" \
            --no-create-home \
            --home-dir "${INSTALL_DIR}" \
            --shell /usr/sbin/nologin \
            "${APP_USER}"
    fi

    # 2. Jerarquia de directorios y permisos POSIX estrictos
    # systemd ejecuta Compose como root; solo root debe poder cambiar su definición.
    run_or_echo "${dry_run}" install -d -m 0750 -o root -g "${APP_GROUP}" "${INSTALL_DIR}"
    if [[ "${PROJECT_ROOT}" != "${INSTALL_DIR}" ]]; then
        run_or_echo "${dry_run}" install -m 0640 "${PROJECT_ROOT}/docker-compose.yml" "${INSTALL_DIR}/"
        if [[ -f "${ENV_FILE}" && ! -e "${INSTALL_DIR}/.env" ]]; then
            run_or_echo "${dry_run}" install -m 0600 "${ENV_FILE}" "${INSTALL_DIR}/.env"
        fi
        if [[ "${dry_run}" == "true" ]]; then
            log_info "[DRY-RUN] Copiar servicios, scripts y Nginx a ${INSTALL_DIR}"
        else
            tar -C "${PROJECT_ROOT}" --exclude=node_modules --exclude=.venv --exclude=dist \
                --exclude='.env*' --exclude='*.sqlite3*' --exclude=__pycache__ \
                -cf - services scripts infra/nginx | tar --no-same-owner -C "${INSTALL_DIR}" -xf -
        fi
    fi
    run_or_echo "${dry_run}" install -d -m 0750 -o "${APP_USER}" -g "${APP_GROUP}" "${LOG_DIR}"

    # 3. Politica de rotacion de logs (logrotate)
    local logrotate_conf="/etc/logrotate.d/taskflow"
    if [[ "${dry_run}" == "true" ]]; then
        printf '[DRY-RUN] Escribir politica logrotate en %s (daily, rotate 14, compress, create 0640 %s %s)\n' \
            "${logrotate_conf}" "${APP_USER}" "${APP_GROUP}"
    else
        cat > "${logrotate_conf}" <<EOF
${LOG_DIR}/*.log {
    daily
    missingok
    rotate 14
    compress
    delaycompress
    notifempty
    create 0640 ${APP_USER} ${APP_GROUP}
}
EOF
        chmod 0644 "${logrotate_conf}"
    fi

    # 4. Unidad systemd para arranque automatico del stack contenedorizado
    local systemd_unit="/etc/systemd/system/taskflow.service"
    if [[ "${dry_run}" == "true" ]]; then
        printf '[DRY-RUN] Instalar unidad systemd en %s y ejecutar systemctl daemon-reload && systemctl enable taskflow.service\n' \
            "${systemd_unit}"
    else
        cat > "${systemd_unit}" <<EOF
[Unit]
Description=TaskFlow Architect Distributed Stack
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=${INSTALL_DIR}
ExecStart=/usr/bin/docker compose up -d --build --remove-orphans
ExecStop=/usr/bin/docker compose down
TimeoutStartSec=300

[Install]
WantedBy=multi-user.target
EOF
        chmod 0644 "${systemd_unit}"
        systemctl daemon-reload
        systemctl enable taskflow.service
    fi

    log_info "Aprovisionamiento de host Linux finalizado."
}

cmd_validate() {
    local engine=""
    if command -v docker >/dev/null 2>&1; then
        engine="docker"
    elif command -v podman >/dev/null 2>&1; then
        engine="podman"
    fi

    if [[ -n "${engine}" ]]; then
        log_info "Validando configuracion de Nginx con ${engine}..."
        "${engine}" run --rm \
            -v "${PROJECT_ROOT}/infra/nginx/nginx.conf:/etc/nginx/nginx.conf:ro" \
            docker.io/library/nginx:1.27-alpine nginx -t
    else
        log_warn "Sin motor de contenedores disponible para validar nginx -t."
    fi

    if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
        log_info "Validando docker-compose.yml..."
        (cd "${PROJECT_ROOT}" && docker compose config -q)
        log_info "docker-compose.yml valido."
    fi
}

usage() {
    cat <<EOF
Uso: $0 [comando]

Comandos:
  init                      Genera .env con secretos aleatorios (chmod 600) y revisa puertos (por defecto).
  provision-host [--dry-run] Configura usuario de sistema Linux, permisos 0750, logrotate y systemd.
  validate                  Valida sintaxis de infra/nginx/nginx.conf y docker-compose.yml.
EOF
}

main() {
    local cmd="${1:-init}"
    shift || true
    case "${cmd}" in
        init)           cmd_init "$@" ;;
        provision-host) cmd_provision_host "$@" ;;
        validate)       cmd_validate "$@" ;;
        -h|--help|help) usage ;;
        *)
            log_error "Comando desconocido: ${cmd}"
            usage
            exit 1
            ;;
    esac
}

main "$@"
