import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmailSender } from '../src/email.js';

test('email sender uses configured Gmail SMTP for arbitrary customer recipients', async () => {
  let transportOptions;
  let sentMessage;
  const sendEmail = createEmailSender(
    'unused-resend-key',
    'HooligansBot <support@example.com>',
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
  assert.equal(sentMessage.from, 'HooligansBot <sender@gmail.com>');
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
