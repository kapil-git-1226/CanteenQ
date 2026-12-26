# Demo walkthrough

Start the standard local Compose stack, seed it, and keep the generated demo password in the
ignored local environment file. Use the accounts listed in the README in separate browser
profiles so the student, operator, and administrator sessions stay independent.

1. As a student, browse the menu, select an open pickup window, and choose Pay at counter.
   Wait for the order number and open the tracking page.
2. As staff, open Kitchen, accept the order, start preparation, and mark it ready. Record
   the counter payment and use the pickup page with the student's code.
3. As admin, open Analytics and select the outlet and service date. Observe the order
   status and payment after the projection catches up.
4. Optionally load the observability profile and look up the checkout in Jaeger.

The automated rehearsal exercises the equivalent API flow with its own outlet and orders.

```bash
export CANTEENQ_DEMO_DISPOSABLE=1
export PAYMENT_PROVIDER=mock
npm run build:packages
npm run seed:demo
npm run demo:verify
```

For a loopback HTTPS rehearsal, set `E2E_GATEWAY_URL` and `GATEWAY_CLIENT_ORIGIN` to the HTTPS
origin and set `NODE_EXTRA_CA_CERTS` to the rehearsal CA certificate.

The local seed creates an administrator for isolated rehearsal use. For a hosted demo,
provision restricted student and staff accounts and retain admin access for the operator.
