export type BillingPlanKey = 'pro' | 'topup_5h' | 'topup_20h'

export interface CheckoutRequest {
  userId: string
  email: string
  plan: BillingPlanKey
  successUrl: string
  cancelUrl: string
}

export interface CheckoutResult {
  checkoutUrl: string
  externalId: string
}

export interface WebhookHandleResult {
  ok: boolean
  status: number
  eventType?: string
  duplicate?: boolean
  message?: string
}

export interface BillingAdapter {
  readonly provider: 'polar'
  createCheckout(req: CheckoutRequest): Promise<CheckoutResult>
  createCustomerPortalUrl(
    externalCustomerId: string,
    returnUrl: string,
    opts?: { polarCustomerId?: string },
  ): Promise<string>
  handleWebhook(request: Request, db: D1Database): Promise<WebhookHandleResult>
}
