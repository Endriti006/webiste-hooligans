import { config as loadEnvironment } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const websiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
loadEnvironment({ path: resolve(websiteRoot, '.env') });

const profiles = {
  ui_studio: {
    brandName: 'NordicUI Studio',
    productName: 'NordicUI Pro Access',
    supportEmail: 'support@nordicui-studio.com',
    sessionCookieName: 'nordicui_session',
    jwtIssuer: 'nordicui-studio-website',
    jwtAudience: 'nordicui-studio-account',
    plans: [
      { id: '1m', licenseTier: '1m', days: 30, amount: 59, title: 'NordicUI Pro Access — 1 Month' },
      { id: '6m', licenseTier: '6m', days: 180, amount: 295, title: 'NordicUI Pro Access — 6 Months' },
      { id: '9m', licenseTier: '9m', days: 270, amount: 413, title: 'NordicUI Pro Access — 9 Months' },
      { id: '1y', licenseTier: '12m', days: 365, amount: 531, title: 'NordicUI Pro Access — 1 Year' }
    ],
    email: {
      licenseSubjectPrefix: 'Your NordicUI Pro Access',
      licenseSubject: (isRenewal) => `Your NordicUI Pro Access ${isRenewal ? 'renewal' : 'key'}`,
      licenseText: (key) => `Your NordicUI Pro access key is ${key}. Keep it private and use it to unlock your private component registry access.`,
      licenseHtml: (safeKey) => `<p>Your NordicUI Pro access key is:</p><p><strong>${safeKey}</strong></p><p>Keep it private and use it to unlock your private component registry access.</p>`,
      loginSubject: 'Your NordicUI Studio sign-in code',
      loginText: (code) => `Your NordicUI Studio sign-in code is ${code}. It expires in 10 minutes. If you did not request it, ignore this email.`,
      loginHtml: (safeCode) => `<p>Your NordicUI Studio sign-in code is:</p><p><strong>${safeCode}</strong></p><p>It expires in 10 minutes. If you did not request it, ignore this email.</p>`
    }
  }
};

const requestedProfile = (process.env.STORE_PROFILE || 'ui_studio').trim();

if (!Object.hasOwn(profiles, requestedProfile)) {
  throw new Error(`Unknown STORE_PROFILE: ${requestedProfile}`);
}

export const productProfile = requestedProfile;
export const productConfig = profiles[productProfile];
