import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

import { router as designsRouter } from './routes/designs.js';
import { router as jobsRouter } from './routes/jobs.js';
import { DEFAULT_CONFIG } from './nest/index.js';
import { ROTATION_MODES } from './nest/parts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(here, '../../client/dist');

export function createApp({ serveClient = true } = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, defaults: DEFAULT_CONFIG, rotationModes: ROTATION_MODES });
  });

  app.use('/api/designs', designsRouter);
  app.use('/api/jobs', jobsRouter);

  // Serve the built client when it exists, so `npm run build && npm start` gives
  // a single deployable process. In development Vite serves the client instead.
  if (serveClient && existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api\/).*/, (req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  }

  app.use((req, res) => res.status(404).json({ error: `No route for ${req.method} ${req.path}` }));

  // Multer and JSON body errors arrive here; return the reason, not a stack.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || err.statusCode || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    if (status >= 500) console.error('[api]', err);
    res.status(status).json({
      error:
        err.code === 'LIMIT_FILE_SIZE'
          ? 'That file is larger than the 20 MB upload limit.'
          : err.message || 'Unexpected server error.',
    });
  });

  return app;
}

export const clientDistPath = clientDist;
