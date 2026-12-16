const getDriverApiBase = () =>
  import.meta.env.VITE_API_URL ||
  (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ? 'http://127.0.0.1:5000'
    : '');

export function getOnboardingFeeRupees(dutyMode?: string): number {
  const mode = String(dutyMode || '').toUpperCase();
  return mode === 'REGULAR' || mode === 'DAILY_TRIPS' || mode === 'OUTSTATION' ? 499 : 0;
}

export function isOnboardingPaymentRequired(dutyMode?: string): boolean {
  return getOnboardingFeeRupees(dutyMode) > 0;
}

export function preloadRazorpayCheckoutScript(): void {
  void loadRazorpayCheckoutScript();
}

function loadRazorpayCheckoutScript(): Promise<boolean> {
  return new Promise(resolve => {
    if (typeof window === 'undefined') return resolve(false);
    if ((window as any).Razorpay) return resolve(true);
    const existing = document.querySelector('script[src*="checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean((window as any).Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      setTimeout(() => resolve(Boolean((window as any).Razorpay)), 2500);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean((window as any).Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export interface OnboardingPaymentParams {
  kycId?: string;
  driverId?: string;
  driverName: string;
  driverPhone: string;
  driverEmail?: string;
  dutyMode: string;
}

export interface VerifiedOnboardingPayment {
  verified: boolean;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  amount_rupees: number;
  duty_mode: string;
  kyc?: any;
}

export async function payOnboardingFeeWithRazorpay(params: OnboardingPaymentParams): Promise<VerifiedOnboardingPayment> {
  const apiBase = getDriverApiBase();
  const rawMode = String(params.dutyMode || '').toUpperCase();
  const normalizedMode =
    rawMode === 'REGULAR' || rawMode === 'DAILY_TRIPS' || rawMode === 'OUTSTATION'
      ? 'REGULAR'
      : 'COMPANY_DUTY';
  const amountRupees = getOnboardingFeeRupees(normalizedMode);
  if (amountRupees <= 0) {
    throw new Error('Company Duty drivers onboard 100% FREE — no payment is required.');
  }
  const amountPaise = amountRupees * 100;

  const scriptLoaded = await loadRazorpayCheckoutScript();
  if (!scriptLoaded || !(window as any).Razorpay) {
    throw new Error('Could not load Razorpay Checkout. Check your internet connection and try again.');
  }

  const receipt = `sjt_onb_${String(params.driverPhone || '').replace(/\D/g, '').slice(-10) || Date.now()}`.slice(0, 40);
  const orderRes = await fetch(`${apiBase}/api/create-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt,
      purpose: 'DRIVER_ONBOARDING',
      duty_mode: normalizedMode,
      notes: {
        purpose: 'DRIVER_ONBOARDING',
        duty_mode: normalizedMode,
        kyc_id: params.kycId || '',
        driver_id: params.driverId || '',
        driver_name: params.driverName || '',
        driver_phone: params.driverPhone || ''
      }
    })
  });

  const orderData = await orderRes.json().catch(() => ({}));
  if (!orderRes.ok || !orderData?.order_id) {
    throw new Error(orderData?.error || 'Could not initialize Razorpay payment order.');
  }

  const checkoutKey = orderData.key_id || import.meta.env.VITE_RAZORPAY_KEY_ID;
  if (!checkoutKey) {
    throw new Error('Razorpay Key ID is not configured.');
  }

  const cleanPhone = String(params.driverPhone || '').replace(/\D/g, '').slice(-10);

  return new Promise<VerifiedOnboardingPayment>((resolve, reject) => {
    let settled = false;
    const finishError = (msg: string) => {
      if (settled) return;
      settled = true;
      reject(new Error(msg));
    };

    const options = {
      key: checkoutKey,
      amount: orderData.amount,
      currency: orderData.currency || 'INR',
      name: 'SJT Tours & Travels Pvt. Ltd.',
      description:
        normalizedMode === 'REGULAR'
          ? `Driver Onboarding Fee — Daily Trips & Outstation (₹${amountRupees})`
          : `Driver Onboarding Fee — Company Duty Shifts (₹${amountRupees})`,
      order_id: orderData.order_id,
      prefill: {
        name: params.driverName || '',
        email: params.driverEmail || (cleanPhone ? `driver.${cleanPhone}@sjttravels.com` : ''),
        contact: cleanPhone
      },
      notes: {
        purpose: 'DRIVER_ONBOARDING',
        duty_mode: normalizedMode,
        kyc_id: params.kycId || '',
        driver_phone: cleanPhone
      },
      theme: {
        color: '#1D4ED8'
      },
      handler: async (response: {
        razorpay_payment_id: string;
        razorpay_order_id: string;
        razorpay_signature: string;
      }) => {
        try {
          const verifyRes = await fetch(`${apiBase}/api/verify-payment`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
              purpose: 'DRIVER_ONBOARDING',
              kyc_id: params.kycId,
              driver_id: params.driverId,
              driver_phone: params.driverPhone,
              driver_email: params.driverEmail,
              duty_mode: normalizedMode,
              amount_rupees: amountRupees
            })
          });
          const verifyData = await verifyRes.json().catch(() => ({}));
          if (!verifyRes.ok || !verifyData?.verified) {
            finishError(verifyData?.error || 'Payment verification failed on server.');
            return;
          }
          if (settled) return;
          settled = true;
          resolve({
            verified: true,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            amount_rupees: amountRupees,
            duty_mode: normalizedMode,
            kyc: verifyData.kyc || null
          });
        } catch (err: any) {
          finishError(err?.message || 'Network error while verifying Razorpay payment.');
        }
      },
      modal: {
        ondismiss: () => {
          finishError('Payment cancelled before completion. Please pay the onboarding fee to complete KYC submission.');
        }
      }
    };

    const rzp = new (window as any).Razorpay(options);
    rzp.on('payment.failed', (failure: any) => {
      const reason = failure?.error?.description || failure?.error?.reason || 'Razorpay payment failed. Please try again.';
      finishError(reason);
    });
    rzp.open();
  });
}
