import { Resend } from 'resend';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

export function createEmailSender(apiKey, from) {
  const resend = new Resend(apiKey);

  return async function sendEmail({ to, subject, text, html }) {
    const { data, error } = await resend.emails.send({
      from,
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
