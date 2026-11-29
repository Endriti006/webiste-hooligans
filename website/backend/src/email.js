import { Resend } from 'resend';
import { createTransport } from 'nodemailer';
import { productConfig } from './productConfig.js';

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
      let response;
      try {
        response = await fetchImplementation(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to, subject, html, text }),
          redirect: 'follow'
        });
      } catch {
        throw new Error('Gmail webhook delivery failed.');
      }
      if (!response.ok) {
        console.error(`[Mailer] Gmail webhook returned HTTP ${response.status}.`);
        throw new Error(`Gmail webhook returned HTTP ${response.status}`);
      }
      console.log(`[Mailer] Gmail Webhook email sent to: ${to}`);
      return { status: response.status };
    }

    const user = smtpUser?.trim() || '';
    const password = typeof smtpPass === 'string'
      ? smtpPass.replace(/\s+/g, '')
      : '';
    if (user || password) {
      const { transport } = getSmtpTransport();
      const isLicenseEmail = subject.startsWith(productConfig.email.licenseSubjectPrefix);
      console.log(
        isLicenseEmail ? '[Mailer] Sending license email to:' : '[Mailer] Sending email to:',
        to
      );
      try {
        return await transport.sendMail({
          from: `${productConfig.brandName} <${user}>`,
          to,
          subject,
          text,
          html
        });
      } catch {
        console.error('[Mailer] SMTP delivery failed.');
        throw new Error('SMTP delivery failed.');
      }
    }

    const configuredApiKey = apiKey?.trim();
    const configuredFrom = from?.trim();
    if (!configuredApiKey || !configuredFrom) {
      throw new Error(
        'Email delivery is not configured. Set SMTP_USER and SMTP_PASS or RESEND_API_KEY and EMAIL_FROM.'
      );
    }

    const isLicenseEmail = subject.startsWith(productConfig.email.licenseSubjectPrefix);
    console.log(
      isLicenseEmail ? '[Mailer] Sending license email to:' : '[Mailer] Sending email to:',
      to
    );
    resend ||= new Resend(configuredApiKey);
    let delivery;
    try {
      delivery = await resend.emails.send({
        from: configuredFrom,
        to,
        subject,
        text,
        html
      });
    } catch {
      throw new Error('Email provider delivery failed.');
    }

    if (delivery.error) {
      throw new Error('Email provider rejected the message.');
    }

    return delivery.data;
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

  return {
    subject: productConfig.email.licenseSubject(isRenewal),
    text: productConfig.email.licenseText(key),
    html: productConfig.email.licenseHtml(safeKey)
  };
}

export function trialLicenseEmail(key, expiresAt) {
  const safeKey = escapeHtml(key);
  const safeExpiry = escapeHtml(expiresAt);
  return {
    subject: `Your ${productConfig.brandName} 3-day free trial`,
    text: `Welcome! Your 3-day trial key is ${key}. It expires at ${expiresAt}. Keep your key private.`,
    html: `<p>Welcome! Your 3-day trial key is:</p><p><strong>${safeKey}</strong></p><p>It expires at ${safeExpiry}. Keep your key private.</p>`
  };
}

export function loginCodeEmail(code) {
  const safeCode = escapeHtml(code);

  return {
    subject: productConfig.email.loginSubject,
    text: productConfig.email.loginText(code),
    html: productConfig.email.loginHtml(safeCode)
  };
}
