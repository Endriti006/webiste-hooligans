import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmailSender, licenseEmail, loginCodeEmail } from '../src/email.js';

test('license and account emails use SkinPreview Studio Pro branding', () => {
  const license = licenseEmail('ABCDE-FGHIJ-KLMNO-PQRST', false);
  assert.equal(license.subject, 'Your SkinPreview Studio Pro License key');
  assert.match(license.text, /SkinPreview Studio Pro License key/);
  assert.match(license.html, /SkinPreview Studio desktop application/);

  const signIn = loginCodeEmail('123456');
  assert.equal(signIn.subject, 'Your SkinPreview Studio Pro sign-in code');
  assert.match(signIn.html, /123456/);
});

test('email sender prioritizes the Gmail HTTPS webhook over SMTP and Resend', async () => {
  let requestUrl;
  let requestOptions;
  const sendEmail = createEmailSender('resend-key', 'ignored@example.com', {
    gmailWebhookUrl: ' https://mailer.example.com/hooks/abc/exec ',
    smtpUser: 'sender@gmail.com',
    smtpPass: 'app-password',
    fetchImplementation: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return { ok: true, status: 200 };
    },
    createSmtpTransport: () => {
      throw new Error('SMTP must not be used when the Gmail webhook is configured');
    }
  });

  await sendEmail({
    to: 'buyer@example.net',
    subject: 'Your license',
    html: '<p>License</p>',
    text: 'License'
  });

  assert.equal(requestUrl, 'https://mailer.example.com/hooks/abc/exec');
  assert.deepEqual(requestOptions, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: 'buyer@example.net',
      subject: 'Your license',
      html: '<p>License</p>',
      text: 'License'
    }),
    redirect: 'follow'
  });
  assert.equal(await sendEmail.verify(), true);
});

test('email sender reports failed Gmail webhook requests', async () => {
  const sendEmail = createEmailSender(undefined, undefined, {
    gmailWebhookUrl: 'https://mailer.example.com/hooks/abc/exec',
    fetchImplementation: async () => ({
      ok: false,
      status: 503,
      text: async () => 'temporarily unavailable'
    })
  });

  await assert.rejects(
    sendEmail({
      to: 'buyer@example.net',
      subject: 'Your license',
      html: '<p>License</p>',
      text: 'License'
    }),
    /Gmail webhook returned HTTP 503: temporarily unavailable/
  );
});

test('email sender uses configured Gmail SMTP for arbitrary customer recipients', async () => {
  let transportOptions;
  let sentMessage;
  const sendEmail = createEmailSender(
    'unused-resend-key',
    'SkinPreview Studio Pro <support@example.com>',
    {
      smtpUser: 'sender@gmail.com',
      smtpPass: 'smtp app-pass word',
      smtpPort: '587',
      createSmtpTransport: (options) => {
        transportOptions = options;
        return {
          verify: async () => true,
          sendMail: async (message) => {
            sentMessage = message;
            return { messageId: 'smtp-message-id' };
          }
        };
      }
    }
  );

  const result = await sendEmail({
    to: 'customer@hotmail.com',
    subject: 'Your license',
    text: 'License details',
    html: '<p>License details</p>'
  });

  assert.deepEqual(transportOptions, {
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    family: 4,
    auth: { user: 'sender@gmail.com', pass: 'smtpapp-password' }
  });
  assert.equal(sentMessage.to, 'customer@hotmail.com');
  assert.equal(sentMessage.from, 'SkinPreview Studio Pro <sender@gmail.com>');
  assert.equal(result.messageId, 'smtp-message-id');
});

test('email sender verifies the configured SMTP connection', async () => {
  let verifyCalls = 0;
  const sendEmail = createEmailSender(undefined, undefined, {
    smtpUser: 'sender@gmail.com',
    smtpPass: 'app-password',
    createSmtpTransport: () => ({
      verify: async () => { verifyCalls += 1; },
      sendMail: async () => ({})
    })
  });

  assert.equal(await sendEmail.verify(), true);
  assert.equal(verifyCalls, 1);
});

test('email sender rejects partial SMTP configuration instead of silently falling back', async () => {
  const sendEmail = createEmailSender('resend-key', 'sender@example.com', {
    smtpUser: 'sender@gmail.com',
    smtpPass: ''
  });

  await assert.rejects(
    sendEmail({ to: 'customer@example.com', subject: 'test', text: 'test', html: '<p>test</p>' }),
    /requires both SMTP_USER and SMTP_PASS/
  );
});
