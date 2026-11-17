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
    gmailWebhookUrl = process.env.GMAIL_WEBHOOK_URL,
    fetchImplementation = fetch,
    createSmtpTransport = createTransport
  } = {}
) {
  let resend;
  let smtp;

  function getSmtpTransport() {
    const user = smtpUser?.trim() || '';
    const password = typeof smtpPass === 'string'
      ? smtpPass.replace(/\s+/g, '')
      : '';
    if (!user || !password) {
      throw new Error('SMTP delivery requires both SMTP_USER and SMTP_PASS.');
    }

    const port = Number(smtpPort || 465);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('SMTP_PORT must be a valid TCP port.');
    }

    smtp ||= createSmtpTransport({
      host: 'smtp.gmail.com',
      port,
      secure: port === 465,
      family: 4,
      auth: { user, pass: password }
    });
    return { transport: smtp, user };
  }

  const sendEmail = async function sendEmail({ to, subject, text, html }) {
    const webhookUrl = gmailWebhookUrl?.trim();
    if (webhookUrl) {
      try {
        const response = await fetchImplementation(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to, subject, html, text }),
          redirect: 'follow'
        });
        if (!response.ok) {
          const responseText = await response.text();
          throw new Error(
            `Gmail webhook returned HTTP ${response.status}${responseText ? `: ${responseText}` : ''}`
          );
        }
        console.log(`[Mailer] Gmail Webhook email sent to: ${to}`);
        return { status: response.status };
      } catch (error) {
        console.error('[Mailer] Gmail Webhook Error:', error);
        throw error;
      }
    }

    const user = smtpUser?.trim() || '';
    const password = typeof smtpPass === 'string'
      ? smtpPass.replace(/\s+/g, '')
      : '';
    if (user || password) {
      const { transport } = getSmtpTransport();
      const isLicenseEmail = subject.startsWith('Your SkinPreview Studio Pro License');
      console.log(
        isLicenseEmail ? '[Mailer] Sending license email to:' : '[Mailer] Sending email to:',
        to
      );
      try {
        return await transport.sendMail({
          from: `SkinPreview Studio Pro <${user}>`,
          to,
          subject,
          text,
          html
        });
      } catch (error) {
        console.error('[Mailer] SMTP Error:', error);
        throw error;
      }
    }

    const configuredApiKey = apiKey?.trim();
    const configuredFrom = from?.trim();
    if (!configuredApiKey || !configuredFrom) {
      throw new Error(
        'Email delivery is not configured. Set SMTP_USER and SMTP_PASS or RESEND_API_KEY and EMAIL_FROM.'
      );
    }

    const isLicenseEmail = subject.startsWith('Your SkinPreview Studio Pro License');
    console.log(
      isLicenseEmail ? '[Mailer] Sending license email to:' : '[Mailer] Sending email to:',
      to
    );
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
  sendEmail.verify = async () => {
    if (gmailWebhookUrl?.trim()) {
      console.log('[Mailer] Gmail Webhook configured');
      return true;
    }

    const user = smtpUser?.trim() || '';
    const password = typeof smtpPass === 'string'
      ? smtpPass.replace(/\s+/g, '')
      : '';
    if (!user && !password) {
      return false;
    }

    try {
      const { transport } = getSmtpTransport();
      await transport.verify();
      console.log('[Mailer] SMTP connection verified ready');
      return true;
    } catch (error) {
      console.error('[Mailer] SMTP Error:', error);
      return false;
    }
  };
  return sendEmail;
}

export function licenseEmail(key, isRenewal) {
  const safeKey = escapeHtml(key);
  const subject = isRenewal
    ? 'Your SkinPreview Studio Pro License renewal'
    : 'Your SkinPreview Studio Pro License key';

  return {
    subject,
    text: `Your SkinPreview Studio Pro License key is ${key}. Keep it private and enter it in the SkinPreview Studio desktop application to activate your single-device license.`,
    html: `<p>Your SkinPreview Studio Pro License key is:</p><p><strong>${safeKey}</strong></p><p>Keep it private and enter it in the SkinPreview Studio desktop application to activate your single-device license.</p>`
  };
}

export function loginCodeEmail(code) {
  const safeCode = escapeHtml(code);

  return {
    subject: 'Your SkinPreview Studio Pro sign-in code',
    text: `Your sign-in code is ${code}. It expires in 10 minutes. If you did not request it, you can ignore this email.`,
    html: `<p>Your sign-in code is:</p><p><strong>${safeCode}</strong></p><p>It expires in 10 minutes. If you did not request it, you can ignore this email.</p>`
  };
}
