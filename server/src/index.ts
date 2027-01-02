import express from 'express';
import cors from 'cors';
import zlib from 'zlib';
import crypto from 'crypto';
import { ENV } from './config/env';
import { connectDB } from './config/db';
import { errorHandler } from './middleware/errorHandler';
import { moneyLock } from './middleware/moneyLock';

import authRoutes from './routes/authRoutes';
import branchRoutes from './routes/branchRoutes';
import userRoutes from './routes/userRoutes';
import customerRoutes from './routes/customerRoutes';
import groupRoutes from './routes/groupRoutes';
import loanRoutes from './routes/loanRoutes';
import collectionRoutes from './routes/collectionRoutes';
import pendingRoutes from './routes/pendingRoutes';
import cashbookRoutes from './routes/cashbookRoutes';
import expenseRoutes from './routes/expenseRoutes';
import transferRoutes from './routes/transferRoutes';
import reportRoutes from './routes/reportRoutes';
import dashboardRoutes, { startDashboardSnapshotScheduler } from './routes/dashboardRoutes';
import enquiryRoutes from './routes/enquiryRoutes';
import loanTierRoutes from './routes/loanTierRoutes';
import masterDataRoutes from './routes/masterDataRoutes';
import logRoutes from './routes/logRoutes';
import notificationRoutes from './routes/notificationRoutes';
import { startScheduledNotificationDispatcher } from './services/notificationService';
import kmRoutes from './routes/kmRoutes';
import reloanRoutes from './routes/reloanRoutes';
import partnerRoutes from './routes/partnerRoutes';
import { tenantMiddleware } from './config/tenantContext';

export const app = express();

app.use(cors({ origin: ENV.CORS_ORIGIN, credentials: true, maxAge: 86400, exposedHeaders: ['ETag'] }));
app.use(express.json());
app.use((req, res, next) => {
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const origJson = res.json.bind(res);
  res.json = ((body: any) => {
    if (res.statusCode >= 500 && ENV.NODE_ENV === 'production' && body?.message) {
      console.error(`[Error] ${req.method} ${req.path}:`, body.message);
      body = { success: false, message: 'Internal server error occurred' };
    }
    if (res.headersSent) {
      return origJson(body);
    }
    let jsonStr: string;
    try {
      jsonStr = JSON.stringify(body);
    } catch {
      return origJson(body);
    }
    const rawBuf = Buffer.from(jsonStr, 'utf8');

    const isCacheableGet =
      (req.method === 'GET' || req.method === 'HEAD') &&
      res.statusCode === 200 &&
      req.headers['x-force-refresh'] !== '1';
    if (isCacheableGet) {
      const hash = crypto.createHash('sha1').update(rawBuf).digest('base64url');
      const etag = `"${hash}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'private, no-cache');
      const ifNoneMatch = String(req.headers['if-none-match'] || '');
      if (ifNoneMatch && (ifNoneMatch === '*' || ifNoneMatch.includes(etag))) {
        res.status(304).end();
        return res;
      }
    }

    if (!acceptEnc.includes('gzip') || rawBuf.length < 1024) {
      return origJson(body);
    }

    zlib.gzip(rawBuf, (err, compressed) => {
      if (res.headersSent) return;
      if (err) {
        origJson(body);
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      res.end(compressed);
    });
    return res;
  }) as any;
  next();
});
app.use(moneyLock);
app.use(tenantMiddleware);

// Health checks
app.get(['/', '/health', '/api/health'], (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), app: 'VIGO MFI API' });
});

// API Routes
app.use(['/api/auth', '/auth'], authRoutes);
app.use('/api/branches', branchRoutes);
app.use('/api/users', userRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/loans', loanRoutes);
app.use('/api/collections', collectionRoutes);
app.use('/api/pending', pendingRoutes);
app.use('/api/cashbook', cashbookRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/transfers', transferRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/enquiries', enquiryRoutes);
app.use('/api/loan-tiers', loanTierRoutes);
app.use('/api/master-data', masterDataRoutes);
app.use('/api/logs', logRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/km-logs', kmRoutes);
app.use('/api/reloans', reloanRoutes);
app.use('/api/partners', partnerRoutes);

// Error Handler
app.use(errorHandler);

if (process.env.NODE_ENV !== 'test') {
  connectDB().then(() => {
    app.listen(ENV.PORT, () => {
      console.log(`VIGO MFI API Server running on port ${ENV.PORT}`);
      startDashboardSnapshotScheduler();
      startScheduledNotificationDispatcher();
    });
  });
}
