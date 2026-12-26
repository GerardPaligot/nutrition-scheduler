#!/usr/bin/env node
// Render the production Compose files with placeholder values and list what must not reach production.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const commit = 'c0ffee'.padEnd(40, '0');
const placeholders = {
  VPS_APP_COMMIT: commit,
  DATABASE_PASSWORD: 'placeholder',
  APP_ORIGIN: 'https://planner.example',
  INGRESS_SUBNET: '192.0.2.0/29',
  INGRESS_GATEWAY: '192.0.2.1',
  INGRESS_FRONTEND_ADDRESS: '192.0.2.2',
};

const { compose } = JSON.parse(readFileSync(new URL('vps-app.json', root), 'utf8'));
const files = compose.flatMap((file) => ['-f', file]);
const rendered = spawnSync('docker', ['compose', '--env-file', '/dev/null', ...files, 'config', '--format', 'json'], {
  cwd: root,
  env: { ...process.env, ...placeholders },
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
});
if (rendered.status !== 0) {
  console.error('docker compose could not render the production configuration.');
  process.exit(1);
}

const services = Object.entries(JSON.parse(rendered.stdout).services ?? {});
const problems = services.length ? [] : ['no service was rendered'];
for (const [name, { image = '', ports = [], healthcheck }] of services) {
  if (ports.length) problems.push(`${name} publishes a port`);
  if (!image.endsWith(`:${commit}`) && !/@sha256:[0-9a-f]{64}$/.test(image)) {
    problems.push(`${name} has an image with neither the commit tag nor a digest`);
  }
  if (!healthcheck?.test?.length || healthcheck.disable || healthcheck.test[0] === 'NONE') {
    problems.push(`${name} has no health check`);
  }
}

for (const problem of problems) console.error(`- ${problem}`);
if (problems.length) process.exit(1);
console.log(`The production configuration is valid for ${services.map(([name]) => name).join(', ')}.`);
