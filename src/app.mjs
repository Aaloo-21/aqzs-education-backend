import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'node:path';

import authRoutes from './routes/auth.mjs';
import homeRoutes from './routes/home.mjs';
import catalogueRoutes from './routes/catalogue.mjs';
import questionRoutes from './routes/questions.mjs';
import mockTestRoutes from './routes/mockTests.mjs';
import announcementRoutes from './routes/announcements.mjs';
import billingRoutes from './routes/billing.mjs';
import adminRoutes from './routes/admin.mjs';
import mediaRoutes from './routes/media.mjs';
import { connectMongo } from './db-mongo.mjs';

// Use process.cwd() — works in both local and Netlify serverless
const __dirname = path.join(process.cwd(), 'src');

export function createApp() {
  const app = express();

  // Connect to MongoDB Atlas (non-blocking — routes still work without it)
  connectMongo().catch(err => console.warn('[MongoDB] Startup connect error:', err.message));

  app.use(helmet({ contentSecurityPolicy: false }));
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || !allowedOrigins.length || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Origin not allowed by CORS'));
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '2mb' }));

  const v1 = express.Router();
  v1.get('/health', (_req, res) => res.json({ ok: true, service: 'aqzs-education-api', version: 'v2-lazy-db', timestamp: new Date().toISOString() }));
  v1.use('/auth', authRoutes);
  v1.use('/home-feed', homeRoutes);
  v1.use('/catalogue', catalogueRoutes);
  v1.use('/questions', questionRoutes);
  v1.use('/mock-tests', mockTestRoutes);
  v1.use('/announcements', announcementRoutes);
  v1.use('/billing', billingRoutes);
  v1.use('/admin', adminRoutes);
  v1.use('/media', mediaRoutes);   // ← Cloudinary signed upload + MongoDB asset store

  // Mount identically for local Express, /api redirects, and Netlify Functions paths
  app.use('/api/v1', v1);
  app.use('/v1', v1);
  app.use('/.netlify/functions/api/v1', v1);

  // Serve Publisher Portal static files in local mode
  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(express.static(publicDir));

  app.use((err, _req, res, _next) => {
    console.error('[API Error]', err);
    res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' });
  });

  return app;
}
