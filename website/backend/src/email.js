import { Resend } from 'resend';
import { createTransport } from 'nodemailer';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

export function createEmailSender(
  apiKey = process.env.RESEND_API_KEY,
  from = process.env.EMAIL_FROM,
  {
    smtpUser = process.env.SMTP_USER?.trim(),
    smtpPass = process.env.SMTP_PASS,
    smtpPort = process.env.SMTP_PORT,
    createSmtpTransport = createTransport
  } = {}
) {
  let resend;
  let smtp;

  return async function sendEmail({ to, subject, text, html }) {
    const configuredFrom = from?.trim() || smtpUser;
    const hasSmtpUser = Boolean(smtpUser);
    const hasSmtpPass = Boolean(smtpPass);
    if (hasSmtpUser !== hasSmtpPass) {
      throw new Error('SMTP delivery requires both SMTP_USER and SMTP_PASS.');
    }

    if (hasSmtpUser) {
      const port = smtpPort === undefined || smtpPort === ''
        ? 465
        : Number(smtpPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('SMTP_PORT must be a valid TCP port.');
      }
      if (!configuredFrom) {
        throw new Error('Email delivery is not configured. Set EMAIL_FROM or SMTP_USER.');
      }
      smtp ||= createSmtpTransport({
        host: 'smtp.gmail.com',
        port,
        secure: port === 465,
        auth: { user: smtpUser, pass: smtpPass }
      });
      return smtp.sendMail({ from: configuredFrom, to, subject, text, html });
    }

    const configuredApiKey = apiKey?.trim();
    if (!configuredApiKey || !configuredFrom) {
      throw new Error(
        'Email delivery is not configured. Set SMTP_USER and SMTP_PASS or RESEND_API_KEY and EMAIL_FROM.'
      );
    }

    resend ||= new Resend(configuredApiKey);
    const { data, error } = await resend.emails.send({
      from: configuredFrom,
      to,
      subject,
      text,
      html
    });

    if (error) {
      throw new Error(`Email provider rejected the message: ${error.message}`);
    }

    return data;
  };
}

export function licenseEmail(key, isRenewal) {
  const safeKey = escapeHtml(key);
  const subject = isRenewal ? 'Your HooligansBot license renewal' : 'Your HooligansBot license key';

  return {
    subject,
    text: `Your HooligansBot license key is ${key}. Keep it private and enter it in the plugin to activate your license.`,
    html: `<p>Your HooligansBot license key is:</p><p><strong>${safeKey}</strong></p><p>Keep it private and enter it in the plugin to activate your license.</p>`
  };
}

export function loginCodeEmail(code) {
  const safeCode = escapeHtml(code);

  return {
    subject: 'Your HooligansBot sign-in code',
    text: `Your sign-in code is ${code}. It expires in 10 minutes. If you did not request it, you can ignore this email.`,
    html: `<p>Your sign-in code is:</p><p><strong>${safeCode}</strong></p><p>It expires in 10 minutes. If you did not request it, you can ignore this email.</p>`
  };
}
