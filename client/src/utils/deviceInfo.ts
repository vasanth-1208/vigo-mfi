import { isMobilePwa } from './authStorage';

function parseUserAgentSummary(ua: string): { os: string; browser: string } {
  let os = '';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) {
    const m = ua.match(/Android\s+([\d.]+)/i);
    os = m ? `Android ${m[1]}` : 'Android';
  } else if (/Windows NT 10/i.test(ua)) os = 'Windows';
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  return { os, browser };
}

export async function getDeviceModelLabel(): Promise<string> {
  if (typeof navigator === 'undefined') return '';
  const ua = navigator.userAgent || '';
  const { os: uaOs, browser } = parseUserAgentSummary(ua);
  const mode = isMobilePwa() ? 'PWA' : 'Browser';

  try {
    const uad = (navigator as any).userAgentData;
    if (uad && typeof uad.getHighEntropyValues === 'function') {
      const hints: any = await Promise.race([
        uad.getHighEntropyValues(['model', 'platform', 'platformVersion']),
        new Promise((resolve) => setTimeout(() => resolve(null), 250))
      ]);
      if (hints) {
        const model = String(hints.model || '').trim();
        let platform = String(hints.platform || '').trim();
        const ver = String(hints.platformVersion || '').trim();
        if (platform === 'Windows' && ver) {
          const major = parseInt(ver.split('.')[0] || '0', 10);
          if (major >= 13) platform = 'Windows 11';
          else if (major > 0) platform = 'Windows 10';
        } else if (platform === 'Android' && ver) {
          platform = `Android ${ver.split('.')[0]}`;
        }
        const parts = [model, platform || uaOs, browser || mode].filter(Boolean);
        if (parts.length > 0) {
          return parts.join(' • ').slice(0, 90);
        }
      }
    }
  } catch {
    // ignore fallback to User-Agent parsing
  }

  return [uaOs, browser, mode].filter(Boolean).join(' • ').slice(0, 90);
}
