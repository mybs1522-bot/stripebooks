import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import Stripe from 'https://esm.sh/stripe@16.2.0?target=deno'

// Initialize Stripe with the standard API secret from Supabase secrets
const stripe = new Stripe(Deno.env.get('STRIPE_API_KEY') as string, {
  apiVersion: '2024-06-20',
  httpClient: Stripe.createFetchHttpClient(),
});

// The secret to verify the webhook signature
const cryptoProvider = Stripe.createSubtleCryptoProvider();

Deno.serve(async (req) => {
  // We only accept POST requests
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const signature = req.headers.get('Stripe-Signature');

  if (!signature) {
    return new Response('Missing Stripe signature', { status: 400 });
  }

  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
  if (!webhookSecret) {
    console.error('Missing STRIPE_WEBHOOK_SECRET environment variable.');
    return new Response('Internal Server Error', { status: 500 });
  }

  try {
    const body = await req.text();
    const event = await stripe.webhooks.constructEventAsync(
      body,
      signature,
      webhookSecret,
      undefined,
      cryptoProvider
    );

    console.log(`Received secure Stripe event: ${event.type} (${event.id})`);

    // Handle the specific event type
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;

      const customerEmail = session.customer_details?.email;
      const paymentIntentId = session.payment_intent as string;

      if (!customerEmail) {
        throw new Error('No customer email found in session.');
      }

      console.log(`Processing successful checkout for: ${customerEmail}`);

      // Forward to the existing email fulfillment function
      // (This avoids us having to rewrite the Resend/SMTP logic directly in here)
      const response = await fetch("https://dhufnozehayzjlsmnvdl.supabase.co/functions/v1/send-book-order-email", {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: customerEmail,
          // Use payment intent as orderId for tracking/fulfillment matching
          orderId: paymentIntentId || session.id
        })
      });

      if (!response.ok) {
        console.error(`Email delivery function failed: ${response.status} ${response.statusText}`);
      } else {
        console.log(`Email successfully requested for ${customerEmail}`);
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });

  } catch (err: any) {
    console.error(`Webhook signature verification failed: ${err.message}`);
    return new Response(`Webhook Error: ${err.message}`, { status: 400 });
  }
})
