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
      smtpPass: 'smtp-app-password',
      smtpPort: '587',
      createSmtpTransport: (options) => {
        transportOptions = options;
        return {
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
    auth: { user: 'sender@gmail.com', pass: 'smtp-app-password' }
  });
  assert.equal(sentMessage.to, 'customer@hotmail.com');
  assert.equal(sentMessage.from, 'HooligansBot <support@example.com>');
  assert.equal(result.messageId, 'smtp-message-id');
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
