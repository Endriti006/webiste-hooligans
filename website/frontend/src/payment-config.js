export function normalizePaddlePaymentConfig(paymentConfig) {
  return {
    ...paymentConfig,
    token: paymentConfig.paddleClientToken,
    environment: paymentConfig.paddleEnvironment
  };
}
