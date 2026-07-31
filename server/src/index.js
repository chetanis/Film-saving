import { existsSync } from 'node:fs';

import * as store from './store.js';
import { createApp, clientDistPath } from './app.js';

const PORT = Number(process.env.PORT) || 5174;

await store.init();

createApp().listen(PORT, () => {
  console.log(`film-saving server listening on http://localhost:${PORT}`);
  console.log(`  data directory: ${store.paths.DATA_DIR}`);
  if (!existsSync(clientDistPath)) {
    console.log('  client not built — run `npm run dev` at the repo root for the Vite dev server');
  }
});
