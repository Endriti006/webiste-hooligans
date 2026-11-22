const profiles = {
  ui_studio: {
    brandName: 'NordicUI Studio',
    brandMark: 'N',
    brandDescription: 'Production React, Tailwind, and Figma UI kits for modern product teams.',
    metadata: {
      title: 'NordicUI Studio — Production React & Figma UI Kits',
      description: 'Production-ready React, Tailwind, and Figma dashboard templates and design systems for web developers.',
      siteName: 'NordicUI Studio',
      themeColor: '#0b0b0d'
    },
    hero: {
      heading: 'Production-Ready UI Kits for Modern Web Apps',
      description: 'Build faster with polished React, TypeScript, Tailwind, and Figma dashboard templates backed by a reusable design system.'
    },
    features: [
      {
        title: 'Responsive React & TypeScript',
        description: 'Accessible, production-ready components and responsive layouts ready to adapt to your product.'
      },
      {
        title: 'Dark & Light Theme Tokens',
        description: 'Consistent color, typography, spacing, and theme tokens for reliable light and dark interfaces.'
      },
      {
        title: 'Figma Auto-Layout Files',
        description: 'Organized Figma libraries with auto-layout, components, and variants that mirror the React implementation.'
      },
      {
        title: 'Instant Registry Access',
        description: 'Receive a license key by email immediately after payment confirmation for access to the private component registry.'
      }
    ],
    plans: [
      {
        id: '1m',
        duration: '1 Month',
        title: 'NordicUI Pro Access — 1 Month',
        price: '€59',
        detail: 'One month of Pro access'
      },
      {
        id: '6m',
        duration: '6 Months',
        title: 'NordicUI Pro Access — 6 Months',
        price: '€295',
        detail: 'Six months of Pro access'
      },
      {
        id: '9m',
        duration: '9 Months',
        title: 'NordicUI Pro Access — 9 Months',
        price: '€413',
        detail: 'Nine months of Pro access'
      },
      {
        id: '1y',
        duration: '1 Year',
        title: 'NordicUI Pro Access — 1 Year',
        price: '€531',
        detail: 'A full year of Pro access'
      }
    ],
    pricing: {
      includedHeading: 'Included with every plan',
      paymentNote: 'Pay securely with Paysera. Your license key is generated automatically after payment confirmation.',
      deliveryNote: 'Your NordicUI Pro access key appears after payment confirmation and is also delivered to your email.',
      sectionEyebrow: 'PROFESSIONAL DESIGN SYSTEMS',
      sectionHeading: 'Ship polished interfaces, faster.',
      sectionDescription: 'Complete checkout through Paysera. Payment details remain with the payment provider.',
      accountEyebrow: 'YOUR ACCOUNT, YOUR ACCESS',
      accountHeading: 'Need to move your access to another device?',
      accountDescription: 'Sign in to review your license status, expiry, and device binding.'
    },
    merchant: {
      businessName: 'Company / Individual Business Name',
      registrationNumber: 'Registration Number (ARBK)',
      address: 'Registered Address',
      supportEmail: 'support@nordicui-studio.com',
      supportPhone: 'Support Phone'
    },
    faqs: [
      {
        question: 'What is included with NordicUI Pro?',
        answer: 'You receive production-ready React and TypeScript components, Tailwind styles, theme tokens, Figma auto-layout libraries, and access to the private component registry.'
      },
      {
        question: 'Do the kits support React and Figma workflows?',
        answer: 'Yes. Components and design patterns are organized across React, TypeScript, Tailwind, and Figma so design and engineering teams can work from the same system.'
      },
      {
        question: 'How do I receive registry access?',
        answer: 'After Paysera confirms payment, your license key is shown on the success page and delivered to your checkout email. Use it to unlock your private registry access.'
      },
      {
        question: 'Can I move my license to another device?',
        answer: 'Yes. Sign in to your account and clear the current hardware binding. A license can be moved once every 24 hours.'
      },
      {
        question: 'Are light and dark themes included?',
        answer: 'Yes. Every plan includes the supplied light and dark design tokens, responsive component examples, and matching Figma library settings.'
      }
    ],
    faqNote: 'NordicUI Pro licenses provide time-limited access to the private component registry and included digital design assets.',
    legal: {
      '/terms': {
        eyebrow: 'LEGAL',
        title: 'Terms of Service',
        sections: [
          ['Digital license', 'A purchase provides time-limited access to NordicUI Pro React, TypeScript, Tailwind, and Figma design assets through the private component registry. Licenses are one-time purchases and do not renew automatically.'],
          ['Permitted use', 'You may use the supplied templates and components in your own commercial or personal end products. You may not resell, redistribute, sublicense, share, or publish the original kits, source files, or registry access as a competing product.'],
          ['Accounts and activation', 'Keep your license key private. Each license is bound to one device, and the current binding can be cleared from your account no more than once every 24 hours. You are responsible for account and device security.'],
          ['Payments and availability', 'Paysera processes payment details under its checkout terms. We may maintain, improve, or update the digital assets while continuing to honor valid licenses and mandatory consumer rights.'],
          ['Questions', 'Contact support@nordicui-studio.com for licensing, account, or purchase questions. Include your purchase email and transaction reference.']
        ]
      },
      '/privacy': {
        eyebrow: 'LEGAL',
        title: 'Privacy Policy',
        sections: [
          ['Information collected', 'We collect the checkout email address needed to deliver the license and the hardware activation metadata needed to validate one-device access. We retain the license key, order reference, payment confirmation, license status, expiry, and limited sign-in metadata.'],
          ['Purpose and limitation', 'This information is used strictly to deliver digital licenses, confirm Paysera payments, validate registry access, operate customer accounts, send transactional emails, and provide support. We do not receive or store full payment-card details.'],
          ['Payment processing', 'Paysera processes payment information as an independent payment provider under its own privacy terms. Transactional email is sent through our configured email provider.'],
          ['Retention and security', 'Records are retained only as needed to operate purchased access, meet accounting obligations, prevent abuse, and provide support. Access controls and security measures are used to protect stored information.'],
          ['Your choices', 'You may request access, correction, or deletion where legally applicable by emailing support@nordicui-studio.com. Some license and transaction records must be retained for legal or security reasons.']
        ]
      },
      '/refund-policy': {
        eyebrow: 'LEGAL',
        title: 'Refund & Delivery Policy',
        sections: [
          ['Instant digital delivery', 'After Paysera confirms payment, the license key is displayed on the confirmation page and sent instantly to the checkout email. Delivery includes private component registry access for the purchased term.'],
          ['14-day refund request', 'To request a refund within 14 days of purchase, email support@nordicui-studio.com with your purchase email, order reference, and reason for the request.'],
          ['Review and outcome', 'We will acknowledge the request, review the delivered access and applicable consumer rights, and explain the outcome and any required Paysera refund steps.'],
          ['Digital access', 'Because licensed templates and source assets are delivered immediately, access may be revoked if a refund is approved. Nothing in this policy limits mandatory consumer rights.']
        ]
      }
    }
  }
};

const requestedProfile = (import.meta.env.VITE_STORE_PROFILE || 'ui_studio').trim();

if (!Object.hasOwn(profiles, requestedProfile)) {
  throw new Error(`Unknown VITE_STORE_PROFILE: ${requestedProfile}`);
}

export const storeProfile = requestedProfile;
export const storeConfig = profiles[storeProfile];
