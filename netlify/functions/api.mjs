// v2 — lazy Prisma imports, all routes fixed 2026-12-13
import 'dotenv/config';
import serverless from 'serverless-http';
import { createApp } from '../../src/app.mjs';

// Create a single app instance reused across warm invocations
const app = createApp();

export const handler = serverless(app);
