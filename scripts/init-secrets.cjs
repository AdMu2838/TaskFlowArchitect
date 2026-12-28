const { randomBytes } = require('node:crypto');
const { existsSync, readFileSync, renameSync, writeFileSync } = require('node:fs');

for (const [name, file] of [
  ['JWT_SECRET', '/jwt/JWT_SECRET'],
  ['POSTGRES_PASSWORD', '/db/POSTGRES_PASSWORD']
]) {
  const supplied = process.env[name];
  if (existsSync(file)) {
    const current = readFileSync(file, 'utf8');
    if (!current || (supplied && supplied !== current)) {
      throw new Error(`${name} no coincide con el volumen existente. Revisa la configuración antes de rotar secretos.`);
    }
    continue;
  }
  const value = supplied || randomBytes(32).toString('hex');
  if (value.trim() !== value || (name === 'JWT_SECRET' && value.length < 32)) {
    throw new Error(`${name} inválido`);
  }
  // Un arranque interrumpido nunca debe dejar un secreto parcial.
  writeFileSync(`${file}.tmp`, value, { mode: 0o440 });
  renameSync(`${file}.tmp`, file);
}
