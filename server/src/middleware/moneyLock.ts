import { Request, Response, NextFunction } from 'express';

// Money-moving handlers read a status or balance and then write. Run them one at a
// time so a double click or two users cannot both pass the same check.
// In-memory: valid for a single server instance only.
const GUARDED =
  /^\/api\/(transfers|expenses)(\/|$)|^\/api\/loans\/[^/]+\/(settle|return-savings|disburse)\/?$|^\/api\/collections\/(reverse|reversal-requests)\/|^\/api\/km-logs\/pay\/?$|^\/api\/pending\/follow-up\/?$|^\/api\/cashbook\/entry\/?$/i;
const MAX_HOLD_MS = 60 * 1000;

let tail: Promise<void> = Promise.resolve();

export function moneyLock(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || !GUARDED.test(req.path)) {
    next();
    return;
  }
  const previous = tail;
  let release!: () => void;
  tail = new Promise<void>((resolve) => (release = resolve));
  void previous.then(() => {
    const timer = setTimeout(release, MAX_HOLD_MS);
    const end = res.end.bind(res);
    res.end = ((...args: any[]) => {
      clearTimeout(timer);
      release();
      return (end as any)(...args);
    }) as any;
    next();
  });
}
