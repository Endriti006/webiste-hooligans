const profiles = {
  ui_studio: {
    brandName: 'NordicUI Studio',
    brandMark: 'N',
    brandDescription: 'Windows Pro software with instant license key delivery and dedicated support.',
    metadata: {
      title: 'NordicUI Studio — Production React & Figma UI Kits',
      description: 'Production-ready React, Tailwind, and Figma dashboard templates and design systems for web developers.',
      siteName: 'NordicUI Studio',
      themeColor: '#0b0b0d'
    },
    hero: {
      heading: 'NordicUI Pro for Windows',
      description: 'Get full access to Windows Pro software with instant license key delivery, ongoing updates, and dedicated support.'
    },
    features: [
      {
        title: 'Full Access & Dedicated Support',
        description: 'Unlock every Pro feature with direct setup assistance and responsive support whenever you need help.'
      },
      {
        title: 'Instant Installer & License Key',
        description: 'Receive your unique access key and direct setup.exe Windows download immediately after payment confirmation.'
      },
      {
        title: 'Ongoing Updates Included',
        description: 'Get continuous performance improvements, compatibility fixes, and new feature releases throughout your active plan.'
      },
      {
        title: 'Flexible Device Management',
        description: 'Review your license status or move your access to a new PC from your account dashboard with 24-hour device resets.'
      }
    ],
    plans: [
      {
        id: '1m',
        duration: '1 Month',
        title: 'NordicUI Pro Access — 1 Month',
        price: '€30',
        detail: 'Full access for 1 month · €30.00/mo',
        features: [
          'Full access to all features & UI kits',
          'Direct support & setup help',
          'Instant license key delivery'
        ]
      },
      {
        id: '6m',
        duration: '6 Months',
        title: 'NordicUI Pro Access — 6 Months',
        price: '€150',
        detail: 'Six months of Pro access · €25.00/mo',
        badge: 'Pay for 5 months + 1 month free',
        savings: 'Save €30 (~17% off)',
        features: [
          'Full access to all features & UI kits',
          'Priority support & setup help',
          '1 month free included'
        ]
      },
      {
        id: '9m',
        duration: '9 Months',
        title: 'NordicUI Pro Access — 9 Months',
        price: '€210',
        detail: 'Nine months of Pro access · €23.33/mo',
        badge: 'Pay for 7 months + 2 months free',
        savings: 'Save €60 (~22% off)',
        features: [
          'Full access to all features & UI kits',
          'Priority support & setup help',
          '2 months free included'
        ]
      },
      {
        id: '1y',
        duration: '1 Year',
        title: 'NordicUI Pro Access — 1 Year',
        price: '€270',
        detail: 'A full year of Pro access · €22.50/mo',
        badge: 'Pay for 9 months + 3 months free',
        savings: 'Save €90 (25% off)',
        featured: true,
        features: [
          'Full access to all features & UI kits',
          'Priority support & setup help',
          '3 months free included'
        ]
      }
    ],
    pricing: {
      includedHeading: 'Included with every plan',
      paymentNote: 'Pay securely with Whop by card or wallet. Visa, Mastercard, Apple Pay, and Google Pay are accepted.',
      deliveryNote: 'Your NordicUI Pro access key appears after payment confirmation and is also delivered to your email.',
      sectionEyebrow: 'PROFESSIONAL DESIGN SYSTEMS',
      sectionHeading: 'Ship polished interfaces, faster.',
      sectionDescription: 'Complete checkout through Whop. Payment details remain with the payment provider.',
      accountEyebrow: 'YOUR ACCOUNT, YOUR ACCESS',
      accountHeading: 'Need to move your access to another device?',
      accountDescription: 'Sign in to review your license status, expiry, and device binding.'
    },
    merchant: {
      businessName: 'Company / Individual Business Name',
      registrationNumber: 'Registration Number (ARBK)',
      address: 'Registered Address',
      supportEmail: 'nordic.uistudio@gmail.com',
      supportPhone: 'Support Phone'
    },
    faqs: [
      {
        question: 'What is included with NordicUI Pro?',
        answer: 'You receive access to the Windows Pro software, ongoing updates, and support for the duration of your plan.'
      },
      {
        question: 'How do I install NordicUI Pro?',
        answer: 'Download the Windows installer after payment confirmation, run setup.exe, and use your license key to activate your access.'
      },
      {
        question: 'How do I receive my license key?',
        answer: 'After Whop confirms payment, your license key is shown on the success page and delivered to your checkout email. Use it to activate your Windows software.'
      },
      {
        question: 'Can I move my license to another device?',
        answer: 'Yes. Sign in to your account and clear the current hardware binding. A license can be moved once every 24 hours.'
      },
      {
        question: 'How long is my license valid?',
        answer: 'Your license is valid for the duration of your purchased plan. Sign in to your account to review its status and expiry.'
      }
    ],
    faqNote: 'NordicUI Pro licenses provide time-limited access to the Windows Pro software.',
    legal: {
      '/terms': {
        eyebrow: 'LEGAL',
        title: 'Terms of Service',
        sections: [
          ['Digital license', 'A purchase provides time-limited access to NordicUI Pro React, TypeScript, Tailwind, and Figma design assets through the private component registry. Licenses are one-time purchases and do not renew automatically.'],
          ['Permitted use', 'You may use the supplied templates and components in your own commercial or personal end products. You may not resell, redistribute, sublicense, share, or publish the original kits, source files, or registry access as a competing product.'],
          ['Accounts and activation', 'Keep your license key private. Each license is bound to one device, and the current binding can be cleared from your account no more than once every 24 hours. You are responsible for account and device security.'],
          ['Payments and availability', 'Whop processes card and wallet payment details under its checkout terms. We may maintain, improve, or update the digital assets while continuing to honor valid licenses and mandatory consumer rights.'],
          ['Questions', 'Contact nordic.uistudio@gmail.com for licensing, account, or purchase questions. Include your purchase email and transaction reference.']
        ]
      },
      '/privacy': {
        eyebrow: 'LEGAL',
        title: 'Privacy Policy',
        sections: [
          ['Information collected', 'We collect the checkout email address needed to deliver the license and the hardware activation metadata needed to validate one-device access. We retain the license key, order reference, payment confirmation, license status, expiry, and limited sign-in metadata.'],
          ['Purpose and limitation', 'This information is used strictly to deliver digital licenses, confirm Whop payments, validate registry access, operate customer accounts, send transactional emails, and provide support. We do not receive or store full payment-card details.'],
          ['Payment processing', 'Whop processes payment information as an independent payment provider under its own privacy terms. Transactional email is sent through our configured email provider.'],
          ['Retention and security', 'Records are retained only as needed to operate purchased access, meet accounting obligations, prevent abuse, and provide support. Access controls and security measures are used to protect stored information.'],
          ['Your choices', 'You may request access, correction, or deletion where legally applicable by emailing nordic.uistudio@gmail.com. Some license and transaction records must be retained for legal or security reasons.']
        ]
      },
      '/refund-policy': {
        eyebrow: 'LEGAL',
        title: 'Refund & Delivery Policy',
        sections: [
          ['Instant digital delivery', 'After Whop confirms payment, the license key is displayed on the confirmation page and sent instantly to the checkout email. Delivery includes private component registry access for the purchased term.'],
          ['14-day refund request', 'To request a refund within 14 days of purchase, email nordic.uistudio@gmail.com with your purchase email, order reference, and reason for the request.'],
          ['Review and outcome', 'We will acknowledge the request, review the delivered access and applicable consumer rights, and explain the outcome and any required Whop refund steps.'],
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
