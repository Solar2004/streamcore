#!/usr/bin/env node
import { createCore } from '../src/core/bootstrap.js';
import { createAddonServer } from '../src/stremio/server.js';

const env = process.env;
const host = env.HOST || '0.0.0.0';
const port = parseInt(env.PORT || '7000', 10);
const { core, config } = createCore({ env });
const server = createAddonServer({ core, config, env });

server.listen(port, host, () => {
  console.log(`streamcore listening on http://${host}:${port}`);
  console.log(`manifest: http://127.0.0.1:${port}/manifest.json`);
  console.log(`sources: ${core.listSources().join(', ')}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
